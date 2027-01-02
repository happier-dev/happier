import { runnerActivationKeyFixture } from '../../../../../../../packages/protocol/src/ephemeralRunner/runnerActivationKey.testkit';
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol';
import { sessionModelSelectionKey } from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createHash } from 'node:crypto';
import * as React from 'react';
import { View } from 'react-native';
import 'fake-indexeddb/auto';

import { createTextModuleMock } from '@/dev/testkit/mocks/text';
import { createAuthoringMemoryHttpBoundary } from '@/dev/testkit/mocks/authoringMemoryHttp';
import { createDeferred, flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createExistingSessionDirectoryPreflightResult } from '@/dev/testkit/fixtures/sessionFixtures';
import { createEmptyAccountBootstrapHttpResponse, createEmptyAccountMigrationCensusHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createUnservedHttpReadLedger } from '@/dev/testkit/harness/unservedHttpReads';
import { reportPopoverContentLayout, withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, type LocalStorageMockHandle } from '@/auth/storage/tokenStorage.web.testHelpers';
import type { SessionSpawnNewResultV1} from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { SessionAuthoringCheckoutCreationDraftV1 } from '@happier-dev/protocol/sessions/authoring/index';
import { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeResponseSchema,
    DaemonContributionRegistryProjectionDescribeRequestSchema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ManagedMachineActionOutputSchemasV1, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import type { HomeViewStateV1, ServerProfile } from '@/sync/domains/server/serverProfiles';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { RPC_METHODS, DaemonProviderModelProjectionRequestV1Schema } from '@happier-dev/protocol/rpc';
import { readOrdinaryNewSessionDraftId, rememberOrdinaryNewSessionDraftId } from '@/sync/domains/state/newSessionTargetUiState';
import { createMinisignTestSigner } from '../../../../../../../scripts/testing/releaseArtifactFixtures.mjs';

installTokenStorageWebPlatformMocks();

const settingsKeyDigestBoundary = vi.hoisted(() => ({
    pause: null as ((identity: string) => Promise<void> | undefined) | null,
}));
vi.mock('@/platform/digest', async importOriginal => {
    const real = await importOriginal<typeof import('@/platform/digest')>();
    return {
        ...real,
        async digest(algorithm: Parameters<typeof real.digest>[0], data: Uint8Array) {
            await settingsKeyDigestBoundary.pause?.(new TextDecoder().decode(data));
            return real.digest(algorithm, data);
        },
    };
});

// A Bot draft's face paints through Skia on native; the platform boundary is the web canvas view here, as in the
// face picker suite, so the composed Bot draft keeps its real face owner.
vi.mock('@/components/sessions/bots/face/BotFaceRasterView', async () => import('@/components/sessions/bots/face/BotFaceRasterView.web'));
// Match the nearest real screen-model fixture's native SDK boundary. This
// hook-only journey never renders Markdown; do not fabricate reveal/parser
// behavior if a new consumer starts using the patched SDK during the test.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Markdown streaming rendering is outside this hook-only journey'); },
}));

const socketBoundary = vi.hoisted(() => ({
    connects: vi.fn(),
    emits: vi.fn(),
    fetches: vi.fn(),
    result: null as SessionSpawnNewResultV1 | null,
    /** The Machine refuses the start with this typed Action failure instead of a creation result. */
    refusal: null as Error | null,
    providerProjection: null as import('@happier-dev/protocol/rpc').DaemonProviderModelProjectionResponseV1 | null,
    exactTeamProjection: null as ReturnType<typeof buildDeferredDaemonProjectionSections> | null,
    cliInventory: null as (() => Promise<void>) | null,
    /** The Machine's Agents answer late and declare these settings. */
    lateAgentSettings: null as Readonly<{ released: Promise<void>; settingsById: Record<string, unknown> }> | null,
    machineRpcCipher: null as import('@/sync/encryption/machineEncryption').MachineEncryption | null,
    nativeSignInStatus: 'signedIn' as 'signedIn' | 'signedOut',
    uninstalledAgentId: null as string | null,
    runReadinessProbeCount: 0,
    controls: new Map<string, Readonly<{ disconnect: () => void; reconnect: () => void }>>(),
}));
const modalBoundary = vi.hoisted(() => ({
    alert: vi.fn((..._args: unknown[]) => { modalBoundary.alertStacks.push(new Error('Alert boundary').stack); }),
    alertStacks: [] as Array<string | undefined>,
    confirm: vi.fn(async (..._args: unknown[]) => false),
    show: vi.fn((params: unknown) => {
        // The person's Create press answers the Action review the receiving Home carries back for a new Project source.
        const props = (params as { props?: { actionId?: string; onAnswer?: (confirmed: boolean) => void } }).props;
        if (props?.actionId === 'session.spawn_new') queueMicrotask(() => props.onAnswer?.(true));
        return 'composed-modal';
    }),
}));
async function readDraftDeletionReview() {
    await vi.waitFor(() => expect(modalBoundary.show).toHaveBeenCalledTimes(1));
    const review = modalBoundary.show.mock.calls[0]![0] as import('@/modal/types').CustomModalConfig;
    const props = review.props as { irreversible: boolean; onAnswer(confirmed: boolean): void };
    expect(props.irreversible).toBe(true);
    expect(props.onAnswer).toBeTypeOf('function');
    return props;
}

const observabilityBoundary = vi.hoisted(() => ({ capture: vi.fn() }));
// Native screen focus (React Navigation) is a platform boundary; tests that cover a Home screen move it.
const screenFocusBoundary = vi.hoisted(() => ({ focused: true }));
const routeBoundary = vi.hoisted(() => ({
    params: {} as Record<string, string | undefined>,
    push: vi.fn(),
    replace: vi.fn(),
    setPickerOptions: undefined as ((options: Record<string, unknown>) => void) | undefined,
}));

vi.mock('@/text', async () => {
    const { en } = await import('@/text/translations/en');
    return createTextModuleMock({ translate: (key, params) => {
        if (key === 'newSession.startPresetProgramMissing') return en.newSession.startPresetProgramMissing({
            presetName: String(params?.presetName ?? ''), path: typeof params?.path === 'string' ? params.path : undefined,
        });
        if (key === 'newSession.worktree.nameStep.taken') return en.newSession.worktree.nameStep.taken({ name: String(params?.name ?? '') });
        if (key === 'machineDetailPage.isolation.outcome.offline') return en.machineDetailPage.isolation.outcome.offline({
            machine: String(params?.machine ?? ''),
        });
        return key === 'errors.errorWithCode'
            ? `${key}:${String(params?.code ?? '')}:${String(params?.message ?? '')}` : key;
    } });
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: {
        alert: (...args) => modalBoundary.alert(...args),
        confirm: (...args) => modalBoundary.confirm(...args),
        show: (params) => modalBoundary.show(params),
    } }).module;
});
vi.mock('expo-router', async () => {
    const React = await import('react');
    const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const router = createExpoRouterMock({
        params: () => routeBoundary.params,
        pathname: '/new',
        navigation: { dispatch: vi.fn(), getState: () => undefined },
        router: { push: routeBoundary.push, replace: routeBoundary.replace, setParams: (params) => { routeBoundary.params = { ...routeBoundary.params, ...params }; } },
    });
    return {
        ...router.module,
        // Expo's Screen SDK boundary applies options in a layout effect. The real
        // React Navigation descriptor below owns option cleanup on route unmount.
        Stack: Object.assign(router.module.Stack, { Screen: function Screen({ options }: { options: Record<string, unknown> }) {
            const navigation = React.useContext(NavigationContext);
            const isFocused = navigation?.isFocused();
            const setPickerOptions = routeBoundary.setPickerOptions;
            React.useLayoutEffect(() => {
                if (setPickerOptions) setPickerOptions(options);
                else navigation?.setOptions(options);
            }, [navigation, isFocused, options, setPickerOptions]);
            return null;
        } }),
        useNavigation: () => React.useContext(NavigationContext) ?? router.module.useNavigation(),
        // Each case owns a fresh route; prior picker overrides must not survive it.
        useLocalSearchParams: () => routeBoundary.params,
    };
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        InteractionManager: {
            runAfterInteractions: (callback: () => void) => {
                callback();
                return { cancel: () => {} };
            },
        },
        useWindowDimensions: () => ({ width: 900, height: 800 }),
    });
});
// The test renderer has no measured recycler viewport. Render the real picker
// rows through the canonical platform-boundary substitute.
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('expo-router/build/react-navigation/native/index', async (importOriginal) => {
    const React = await import('react');
    return {
        ...await importOriginal<typeof import('expo-router/build/react-navigation/native/index')>(),
        useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(effect, [effect]),
        useIsFocused: () => screenFocusBoundary.focused,
    };
});
vi.mock('@/utils/system/sentry', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/system/sentry')>(),
    captureExceptionIfEnabled: (error: unknown, context?: unknown) => observabilityBoundary.capture(error, context),
}));
vi.mock('socket.io-client', async () => {
    const { createSocketIoManagerBoundaryStub } = await import('@/dev/testkit/mocks/socketIo');
    return { io: (serverUrl: string, options: { auth?: { token?: string } }) => {
        const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const publish = (event: string, ...args: unknown[]) => {
            for (const listener of listeners.get(event) ?? []) listener(...args);
        };
        const socket = {
            io: createSocketIoManagerBoundaryStub(),
            connected: false,
            id: 'composed-socket',
            connect() {
                socket.connected = true;
                socketBoundary.connects(serverUrl, options.auth?.token);
                publish('connect');
            },
            disconnect() {
                socket.connected = false;
                publish('disconnect', 'io client disconnect');
            },
            on(event: string, listener: (...args: unknown[]) => void) {
                const registered = listeners.get(event) ?? new Set();
                registered.add(listener);
                listeners.set(event, registered);
            },
            off(event: string, listener: (...args: unknown[]) => void) {
                listeners.get(event)?.delete(listener);
            },
            async emitWithAck(event: string, payload: unknown) {
                socketBoundary.emits({
                    serverUrl,
                    token: options.auth?.token,
                    event,
                    payload,
                });
                if (typeof payload === 'object' && payload !== null
                    && 'method' in payload && typeof payload.method === 'string'
                    && 'params' in payload) {
                    const cipher = typeof payload.params === 'string' ? socketBoundary.machineRpcCipher : null;
                    const { socketRpcCodec } = await import('@happier-dev/sync-client/rpc/socketRpcCodec');
                    const content = cipher ? { mode: 'e2ee' as const, cipher } : { mode: 'plain' as const };
                    const request = await socketRpcCodec.decodeRequestParams(content, payload.params, payload.method);
                    const reply = async (result: unknown) => ({
                        ok: true, result: await socketRpcCodec.encodeResponse(content, result, request.callId),
                    });
                    if (payload.method.endsWith(`:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`)) {
                        return reply(createExistingSessionDirectoryPreflightResult(request.params));
                    }
                    if (payload.method.endsWith(`:${RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION}`) && socketBoundary.providerProjection) {
                        const projectionRequest = DaemonProviderModelProjectionRequestV1Schema.parse(request.params);
                        return reply(socketBoundary.providerProjection.status === 'success' && projectionRequest.teamCredentialResources
                            ? { ...socketBoundary.providerProjection, teamCredentialResources: projectionRequest.teamCredentialResources }
                            : socketBoundary.providerProjection);
                    }
                    if (payload.method.includes('contributionRegistryProjection.describe')) {
                        const exact = socketBoundary.exactTeamProjection;
                        if (exact) {
                            const { sectionRead } = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(request.params);
                            if (!sectionRead) return reply(exact.manifest);
                            if ([sectionRead.digest, ...sectionRead.includeDigests ?? []].includes(exact.manifest.sections.settingsById!)) {
                                return { ok: false, error: 'Machine settings section unavailable' };
                            }
                            return reply(exact.read(sectionRead.digest, sectionRead.offset, sectionRead.includeDigests));
                        }
                        const { BUNDLED_CANONICAL_AGENT_DECLARATIONS } = await import('@/agents/registry/generatedBundledPluginEntries');
                        await socketBoundary.lateAgentSettings?.released;
                        return reply({ protocolVersion: 1, projection: PluginProjectionV2Schema.parse({
                            v: 2, generation: 1,
                            installedPackagesById: socketBoundary.lateAgentSettings ? { 'happier.agent.claude': {
                                id: 'happier.agent.claude', enabled: true, displayName: 'Claude',
                                source: { kind: 'builtin', locator: 'happier.agent.claude' },
                            } } : {},
                            agentsById: Object.fromEntries(Object.entries(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES).map(([id, identity]) => [id, {
                                id, identity, title: id,
                                // The real daemon projects the Agent's binding requirements.
                                // Omitting them makes Team readiness unknown even after consent.
                                cli: socketBoundary.cliInventory ? BUNDLED_CANONICAL_AGENT_DECLARATIONS[id as keyof typeof BUNDLED_CANONICAL_AGENT_DECLARATIONS]?.cli ?? undefined : undefined,
                                providerRequirements: BUNDLED_CANONICAL_AGENT_DECLARATIONS[id as keyof typeof BUNDLED_CANONICAL_AGENT_DECLARATIONS]?.providerRequirements ?? undefined,
                                // Match projection/v2.ts: manifest-local services become qualified on the wire.
                                connectedAccounts: (BUNDLED_CANONICAL_AGENT_DECLARATIONS[id as keyof typeof BUNDLED_CANONICAL_AGENT_DECLARATIONS]?.connectedAccounts ?? [])
                                    .map(declaration => ({ ...declaration, service: typeof declaration.service === 'string'
                                        ? { pluginId: identity.pluginId, localId: declaration.service } : declaration.service })),
                                capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                            }])),
                            actionsById: {}, familiesById: {}, resourcesById: {}, settingsById: socketBoundary.lateAgentSettings?.settingsById ?? {}, diagnostics: [],
                        }) });
                    }
                    if (payload.method.endsWith(`:${RPC_METHODS.CAPABILITIES_DETECT}`)) {
                        await socketBoundary.cliInventory?.();
                        if (socketBoundary.uninstalledAgentId) socketBoundary.runReadinessProbeCount++;
                        return reply({ protocolVersion: 1,
                            results: Object.fromEntries(Object.keys(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES).map(agentId => [`cli.${agentId}`, {
                                ok: true, checkedAt: Date.now(), data: { agentId, title: agentId, installed: agentId !== socketBoundary.uninstalledAgentId,
                                    version: '1', latestVersion: null, update: { supported: false, command: null },
                                    signIn: { status: socketBoundary.nativeSignInStatus, loginSupport: 'status_only' }, platform: { supported: true },
                                    install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] },
                            }])),
                        });
                    }
                    if (payload.method.includes('agentInstallJobs.list')) return reply({ jobs: [] });
                }
                return {
                    ok: true,
                    result: socketBoundary.result ?? { type: 'error', code: 'spawn_failed', retryable: false },
                };
            },
            timeout() {
                return socket;
            },
            emit: vi.fn(),
        };
        socketBoundary.controls.set(serverUrl, {
            disconnect: () => {
                socket.connected = false;
                publish('disconnect', 'transport close');
            },
            reconnect: () => socket.connect(),
        });
        return socket;
    } };
});

/** The composer hands AgentInput its live prompt store; the test reads the text it currently holds. */
function composerText(composer: Readonly<{ props: { value: unknown } }>): string {
    const value = composer.props.value;
    return typeof value === 'string' ? value : (value as { getPrompt: () => string }).getPrompt();
}

/** Mount the popover's live subscription before using the selection content it produces. */
async function selectMountedComposerMachine(content: React.ReactNode, token: string, machine: Machine, serverId: string) {
    const { NewSessionMachineSelectionContent } = await import('../components/NewSessionMachineSelectionContent');
    const picker = await renderScreen(<InjectedAuthProvider credentials={{ token }}>{content}</InjectedAuthProvider>);
    try {
        await act(async () => picker.root.findByType(NewSessionMachineSelectionContent).props.onSelectScopedMachine({
            ...machine, serverId, serverName: '',
        }));
    } finally { await picker.unmount(); }
}

function tokenFor(accountId: string): string {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${encode({ alg: 'none' })}.${encode({ sub: accountId, sid: `sign-in-${accountId}`, tokenEpoch: 1,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })}.signature`;
}

function sessionSpawnCalls() {
    return sessionCreationEffects;
}

// Collect the real cold module graph after installing its platform boundaries.
// Imports are setup work, not part of the timed Home/creation behavior.
const localStorageHandle: LocalStorageMockHandle = installLocalStorageMock();
const navigatorLocksDescriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks');
let pendingSpawnCustodyLock: Readonly<{ wait: Promise<void>; requested(): void }> | null = null;
const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
        // Web Locks admits both `request(name, callback)` and `request(name, options, callback)`.
        request: async function request<T>(
            name: string,
            optionsOrCallback: LockOptions | (() => T | Promise<T>),
            maybeCallback?: () => T | Promise<T>,
        ): Promise<T> {
            const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
            if (!callback) throw new Error('navigator.locks.request stub requires a callback');
            if (pendingSpawnCustodyLock && name.startsWith('happier:session-spawn-attempts-v2:')) {
                pendingSpawnCustodyLock.requested();
                await pendingSpawnCustodyLock.wait;
            }
            return await callback();
        },
    },
});
process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `multi_home_create_${Date.now()}_${Math.random()}`;
routeBoundary.params = {
    machineId: 'machine-b',
    directory: '/workspace/project',
    spawnServerId: 'srv_home_b',
};
await loadSyncSingletonForTests();
const { sync } = await import('@/sync/syncEngine');
const profiles = await import('@/sync/domains/server/serverProfiles');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
await prepareSessionDraftPersistenceStorage();
const { useNewSessionScreenModel } = await import('./useNewSessionScreenModel');
const { useTemporaryComputerLaunch } = await import('./useTemporaryComputerLaunch');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
const [{ createPrepareSessionSpawnInput }, { listSpawnConnectedServicesForActions }, { createSessionCreationActionHttpBoundary }] = await Promise.all([
    import('../../../../../../cli/src/session/creation/prepareSessionSpawnInput'),
    import('@/sync/ops/actions/agentInventoryActionDeps'),
    import('@/dev/testkit/harness/sessionCreationActionHttpBoundary'),
]);
/** Machine rows a Project-file copy reads its source from, keyed by Machine id. */
const workspaceSyncSources = new Map<string, ReturnType<typeof createPlainMachineRowFixture>>();
const sessionCreationHttpBoundaries = new Map<string, Awaited<ReturnType<typeof createSessionCreationActionHttpBoundary>>>();
// Observe the actual native effect after the receiving Action executor admits it.
const sessionCreationEffects: Array<Readonly<{ serverUrl: string; token: string; input: unknown; requestHeaders: Headers }>> = [];
// HTTP is the system boundary; draft reopening, Send, hydration and tuple publication stay real.
let sessionHttpBoundary: ((url: string, init?: RequestInit) => Response | null | Promise<Response | null>) | null = null;
let accountHttpSettings: Record<string, unknown> | null = null;
let artifactHttpBoundary: ((url: string, init?: RequestInit) => Promise<Response> | null) | null = null;
// The HTTP snapshot fixture is independent of the client projection under test.
const machineHttpSnapshots = new Map<string, readonly Machine[]>();

/**
 * An ordinary New Session entry opened now, then the sidebar Space changes: the entry keeps the Space it opened in,
 * and the first authored edit stores it with the draft (as the authoring autosave does).
 */
async function captureOrdinaryEntrySpaceDraft(scope: Readonly<{ serverId: string; accountId: string }>, afterEntry: () => Promise<unknown>): Promise<string> {
    const { useNewSessionOrganizationPlacement } = await import('../organization/useNewSessionOrganizationPlacement');
    const { seedNewSessionDraftV1 } = await import('../newSessionDraftSeed');
    const entry = await renderHook(() => useNewSessionOrganizationPlacement({
        serverId: scope.serverId, executionTarget: null, directory: '', startInActiveSpace: true,
    }));
    try {
        await act(async () => { await afterEntry(); });
        const spaceMembership = entry.getCurrent().spaceMembership;
        if (!spaceMembership) throw new Error('Expected the ordinary entry to start in the active Space');
        const draftId = seedNewSessionDraftV1({ scope, seed: { spaceMembership } });
        if (!draftId) throw new Error('Expected the authored ordinary draft');
        return draftId;
    } finally { await entry.unmount(); }
}

async function selectHomeView(state: HomeViewStateV1): Promise<void> {
    await profiles.saveHomeViewState(state);
    const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
    await updateEffectiveHomeViewState(() => state, { scope: 'tab' });
}


/** The draft's Instructions menu, as its composer chip opens it (owner 2026-10-30: Instructions are a setup-rail chip). */
function renderInstructionsMenu(props: Readonly<{ agentInputExtraActionChips?: ReadonlyArray<AgentInputExtraActionChip> }>) {
    const chip = props.agentInputExtraActionChips?.find(candidate => candidate.key === 'new-session-instructions');
    const content = chip?.collapsedContentPopover?.renderContent;
    if (typeof content !== 'function') throw new Error('The draft has no Instructions chip');
    return content({ requestClose: () => {} } as never);
}

const unservedReads = createUnservedHttpReadLedger();

describe('multi-Home Session creation composition', () => {

    afterEach(() => {
        // This file owns the real Sync singleton, including background bootstrap.
        // Retire the previous Account before the next case replaces Home HTTP.
        sync?.disconnectServer();
    });

    beforeEach(async () => {
        unservedReads.reset();
        unservedReads.reportOnFailure();
        pendingSpawnCustodyLock = null;
        modalBoundary.alert.mockClear();
        observabilityBoundary.capture.mockClear();
        modalBoundary.alertStacks = [];
        socketBoundary.fetches.mockClear();
        sessionHttpBoundary = null;
        accountHttpSettings = null;
        artifactHttpBoundary = null;
        machineHttpSnapshots.clear();
        sessionCreationHttpBoundaries.clear();
        workspaceSyncSources.clear();
        sessionCreationEffects.length = 0;
        socketBoundary.result = null;
        socketBoundary.refusal = null;
        socketBoundary.providerProjection = null;
        socketBoundary.exactTeamProjection = null;
        socketBoundary.cliInventory = null;
        socketBoundary.lateAgentSettings = null;
        socketBoundary.machineRpcCipher = null;
        modalBoundary.confirm.mockClear();
        socketBoundary.nativeSignInStatus = 'signedIn';
        socketBoundary.uninstalledAgentId = null;
        socketBoundary.runReadinessProbeCount = 0;
        routeBoundary.replace.mockClear();
        routeBoundary.push.mockClear();
        routeBoundary.params = { machineId: 'machine-b', directory: '/workspace/project', spawnServerId: 'srv_home_b' };
        const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const { resetMachinePoolSyncRuntimeForTests } = await import('@/sync/engine/machines/machinePoolSyncRuntime');
        resetServerFeaturesClientForTests();
        resetMachinePoolSyncRuntimeForTests();
        await resetServerReachabilitySupervisors();
        const [{ CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION}, { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent}] = await Promise.all([import('@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1'), import('@happier-dev/protocol/machines/machineStoredContent')]);
        const { buildServerFeaturesResponse } = await import('@/hooks/server/serverFeaturesTestUtils');
        const { MachineAccessGrantsListResponseV1Schema } = await import('@happier-dev/protocol/machines/machineAccessV1');
        const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const { parseToken } = await import('@/utils/auth/parseToken');
        const features = buildServerFeaturesResponse();
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        const authoringMemoryHttp = createAuthoringMemoryHttpBoundary();
        setRuntimeFetch(createSessionReadBatchFetchBoundary(async (input, init) => {
            const authoringResponse = await authoringMemoryHttp.handle(input, init);
            if (authoringResponse) return authoringResponse;
            const url = String(input);
            socketBoundary.fetches(url, init?.method ?? 'GET');
            const artifactResponse = artifactHttpBoundary?.(url, init);
            if (artifactResponse) return await artifactResponse;
            const sessionResponse = await sessionHttpBoundary?.(url, init);
            if (sessionResponse) return sessionResponse;
            if (new URL(url).pathname.startsWith('/v1/actions/session.spawn_new')) {
                const actionResponse = await sessionCreationHttpBoundaries.get(new URL(url).origin)?.handle(new URL(url), init);
                if (actionResponse) return actionResponse;
            }
            const { origin, pathname } = new URL(url);
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
                const profile = profiles.resolveUniqueServerProfileByUrl(origin, { includeCanonicalServerUrl: true });
                return Response.json({
                    ...features,
                    capabilities: {
                        ...features.capabilities,
                        serverIdentity: { serverIdentityId: profile?.serverIdentityId ?? null },
                        accountStoredContentCompatibility: {
                            v: 1,
                            minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                            currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                            declarationTransport: 'http-header-and-socket-auth-v1',
                        },
                    },
                });
            }
            const fixtureMachineId = /^\/v1\/machines\/(machine-[bc])(?:\/access)?$/.exec(pathname)?.[1];
            if (fixtureMachineId && pathname.endsWith('/access')) {
                const token = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '') ?? '';
                const custodian = { accountId: parseToken(token), displayName: 'Machine owner' };
                return Response.json(MachineAccessGrantsListResponseV1Schema.parse({
                    machineId: fixtureMachineId, custodian,
                    access: { custodian, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
                    canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
                }));
            }
            if (url.endsWith('/v1/machines/read-batch') && init?.method === 'POST') {
                const token = new Headers(init.headers).get('authorization')?.replace(/^Bearer /, '') ?? '';
                return createMachineReadBatchResponseFixture(init.body,
                    id => id === 'machine-b' || id === 'machine-c' ? createPlainMachineRowFixture({ id, accountId: parseToken(token),
                        machine: machineHttpSnapshots.get(new URL(url).origin)?.find(machine => machine.id === id) }) : null);
            }
            if (fixtureMachineId) {
                return Response.json({
                    machine: { id: fixtureMachineId, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER },
                });
            }
            if (url.endsWith('/v1/machines/pools/list')) return Response.json({ pools: [] });
            if (new URL(url).pathname === managedMachineActionEndpointPathV1('machines.managed.list')) {
                return Response.json(ManagedMachineActionOutputSchemasV1['machines.managed.list'].parse({ machines: [] }));
            }
            if (new URL(url).pathname === '/v1/machines') return Response.json((machineHttpSnapshots.get(new URL(url).origin) ?? []).map((machine) => ({
                ...machine, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                metadata: encodePlainMachineStoredContent(machine.metadata),
                daemonState: machine.daemonState ? encodePlainMachineStoredContent(machine.daemonState) : null,
            })));
            if (url.endsWith('/v1/account/encryption')) return Response.json({ mode: 'plain', updatedAt: 1 });
            if (url.endsWith('/v1/account/encryption/currentness')) return Response.json({ mode: 'plain', version: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
            if (new URL(url).pathname === '/v1/account/profile') {
                const token = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '') ?? '';
                return Response.json(AccountProfileSchema.parse({ ...profileDefaults, id: parseToken(token) }));
            }
            if (url.endsWith('/v1/account/entity-rows/connected-accounts/purposes')) {
                const { ConnectedAccountCatalogRowReadResponseV1Schema, emptyConnectedAccountCatalogRecordV1 } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
                return Response.json(ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
                    content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1('purposes') } }));
            }
            if (url.endsWith('/v2/account/settings') && (!init?.method || init.method === 'GET')) return Response.json({
                content: accountHttpSettings ? { t: 'plain', v: accountHttpSettings } : null, version: accountHttpSettings ? 2 : 1 });
            if (url.endsWith('/v1/auth/ping') || url.endsWith('/health')) return Response.json({ ok: true });
            const bootstrapResponse = createEmptyAccountMigrationCensusHttpResponse(new URL(url).pathname, init)
                ?? createEmptyAccountBootstrapHttpResponse(new URL(url).pathname, init);
            if (bootstrapResponse) return bootstrapResponse;
            return unservedReads.refuse(init?.method ?? 'GET', url);
        }));
    });

    afterAll(async () => {
        restoreExecutorModuleLoader();
        const { resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        resetRuntimeFetch();
        sync?.disconnectServer();
        localStorageHandle?.restore();
        if (navigatorLocksDescriptor) Object.defineProperty(globalThis.navigator, 'locks', navigatorLocksDescriptor);
        else Reflect.deleteProperty(globalThis.navigator, 'locks');
        if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
        socketBoundary.controls.clear();
    });

    async function arrangeFocusedHomeA(fixtureSuffix = '', options: Readonly<{
        applyConnectionManager?: boolean;
        recoverySecret?: string;
        whileOpeningKeyHeld?: Promise<void>;
        beforeActivateHome?: (home: Awaited<ReturnType<typeof profiles.adoptHomeProfile>>) => Promise<void>;
    }> = {}) {
        const normalizedSuffix = fixtureSuffix ? `_${fixtureSuffix.replace(/-/g, '_')}` : '';
        const urlSuffix = fixtureSuffix ? `-${fixtureSuffix}` : '';
        const homeA = await profiles.adoptHomeProfile({
            descriptor: {
                v: 1,
                homeServerIdentityId: `srv_home_a${normalizedSuffix}`,
                canonicalServerUrl: `https://home-a${urlSuffix}.example.test`,
                revision: 1,
                endpoints: [{ kind: 'https', url: `https://home-a${urlSuffix}.example.test` }],
            },
            source: 'manual',
            preserveUserLabel: true,
        });
        await options.beforeActivateHome?.(homeA);
        const homeAScopeId = profiles.resolveServerProfileScopeId(homeA);
        const homeAToken = tokenFor('account-a');
        const credentials = options.recoverySecret ? { token: homeAToken, secret: options.recoverySecret } : { token: homeAToken };
        await expect(TokenStorage.setCredentialsForServerUrl(
            homeA.serverUrl,
            { serverId: homeAScopeId },
            credentials,
        )).resolves.toBe(true);
        await profiles.setActiveServerId(homeAScopeId, { scope: 'device' });
        await profiles.setActiveServerId(homeAScopeId, { scope: 'tab' });
        await selectHomeView({
            version: 1,
            activeTargetKind: 'server',
            activeTargetId: homeAScopeId,
            groups: [{ id: `home-a-group${urlSuffix}`, name: 'Home A', serverIds: [homeAScopeId] }],
        });
        if (options.applyConnectionManager) {
            // Descriptor-backed foreground HTTP needs the transport publication
            // the real connection owner establishes before Sync bootstrap.
            const { syncSwitchServer } = await import('@/sync/sync');
            const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
            await syncSwitchServer(null);
            const restore = restoreConnectionToActiveServer(credentials);
            if (options.whileOpeningKeyHeld) await Promise.race([restore, options.whileOpeningKeyHeld]);
            await restore;
        } else {
            await sync!.switchServer({ token: homeAToken });
            // Hook-only creation journeys drive the applied-scope producer;
            // foreground admission journeys also require its HTTP transport.
            const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
            publishAppliedActiveServerSnapshot(profiles.getActiveServerSnapshot());
        }
        return { profiles, homeA, homeAScopeId, homeAToken, credentials };
    }

    async function waitForReceivedAccountSettings() {
        const { storage } = await import('@/sync/domains/state/storageStore');
        await vi.waitFor(() => expect(storage.getState().accountSettingsSyncStatus.state).toBe('synced'));
    }

    async function createDraftSurfaceCoreHttpBoundary() {
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        return (path: string): Response | null => {
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'account-a' });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v2/cursor') return Response.json({ cursor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            if (path === '/v2/sessions' || path === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/friends') return Response.json({ friends: [] });
            if (path === '/v1/kv') return Response.json({ items: [] });
            return null;
        };
    }

    /** Save as a foreground editor does: it prepares the Account's draft storage, which a starting connection can postpone. */
    async function saveForegroundDraft(scope: Readonly<{ serverId: string; accountId: string }>, address: Readonly<{ kind: 'newSession'; draftId: string }>) {
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { flushSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        await vi.waitFor(async () => {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected the active Account');
            await sync!.prepareSessionDraftSurface(lifetime, [address]);
            expect(await flushSessionDraft({ scope, address })).toMatchObject({ status: 'clean' });
        });
    }

    async function arrangeProductionCreateBoundary(params: Readonly<{
        activeServerId: string;
        accountId?: string;
        targetServerId?: string;
        authoringOriginAtBirth?: boolean;
        onAdmittedSpawn?: Parameters<typeof createSessionCreationActionHttpBoundary>[0]['sessionSpawnNew'];
        useOpeningSettingsScope?: boolean;
        useEncryptedMachineRow?: boolean;
        additionalMachine?: Readonly<{ id: string; host: string; overrides?: Partial<import('@/sync/domains/state/storageTypes').Machine> }>;
        routeMachineId?: string;
        computerOwner?: NonNullable<Machine['access']>['custodian'];
        operationProtocolCapabilities?: import('@/sync/domains/state/storageTypes').Machine['operationProtocolCapabilities'];
        managedInputRuntime?: import('@/sync/domains/state/storageTypes').Machine['managedInputRuntime'];
    }>) {
        const { createHydratedPlainMachineFixture, createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().activateProfileScope({ serverId: params.activeServerId, accountId: params.accountId ?? 'account-a' });
        if (!params.useOpeningSettingsScope) {
            await storage.getState().activateSettingsScope({ serverId: params.activeServerId, accountId: params.accountId ?? 'account-a' });
            storage.getState().applySettings(storage.getState().settings, 1);
        }
        if (params.targetServerId) {
            const machine = createMachineFixture({
                id: params.routeMachineId ?? 'machine-b',
                ...(params.computerOwner ? { isShared: true, accessClass: 'full', access: {
                    custodian: params.computerOwner, role: 'use', resourceMode: 'plain', accessState: 'ready',
                } } : {}),
                ...(params.managedInputRuntime ? { managedInputRuntime: params.managedInputRuntime } : {}),
                ...(params.authoringOriginAtBirth || params.operationProtocolCapabilities ? { operationProtocolCapabilities: {
                    ...(params.authoringOriginAtBirth ? { sessionSpawnAuthoringOrigin: { protocolVersions: [1] } } : {}),
                    ...params.operationProtocolCapabilities,
                }, operationProtocolCapabilitiesRevision: 1 } : {}),
                activeAt: Date.now(),
                metadata: {
                    host: params.routeMachineId === 'machine-c' ? 'Other computer' : 'home-b-machine',
                    platform: 'linux',
                    happyCliVersion: '0.0.0-test',
                    happyHomeDir: '/workspace/.happy',
                    homeDir: '/workspace',
                },
            });
            const targetProfile = profiles.getServerProfileById(params.targetServerId);
            if (!targetProfile) throw new Error('Creation fixture has no target Home profile');
            const targetCredentials = await TokenStorage.getCredentialsForServerUrl(targetProfile.serverUrl, { serverId: params.targetServerId });
            if (!targetCredentials) throw new Error('Creation fixture has no target Home credentials');
            const { parseToken } = await import('@/utils/auth/parseToken');
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const account = await captureLazyActionAccountContext(params.targetServerId);
            onTestFinished(account.dispose);
            const { accountMode } = await account.resolveAccountEncryption();
            const boundary = await createSessionCreationActionHttpBoundary({
                account, machineId: machine.id, machine, tokenEpoch: 1,
                readWorkspaceSyncSource: sourceId => workspaceSyncSources.get(sourceId),
                custodian: params.computerOwner ?? { accountId: account.accountId, displayName: 'Machine owner' },
                prepareSessionSpawnNewInput: createPrepareSessionSpawnInput({ token: account.credentials.token, sessionId: '', mode: accountMode, ctx: null },
                    { serverId: targetProfile.serverIdentityId!, serverHttpBaseUrl: targetProfile.serverUrl }, {
                        spawnConnectedServicesList: (input, context) => listSpawnConnectedServicesForActions({ ...input, signal: context?.signal }),
                    }),
                sessionSpawnNew: async (spawn) => {
                    const { admittedInput, context } = spawn;
                    if (!admittedInput) throw new Error('Expected admitted Session creation input');
                    const received = boundary.requests.find(request => request.remote.requestId === context?.actionRequestId);
                    if (!received) throw new Error('Expected the actual receiving HTTP request');
                    const requestHeaders = received.remote.requestHeaders;
                    sessionCreationEffects.push({ serverUrl: targetProfile.serverUrl,
                        token: requestHeaders.get('authorization')?.replace(/^Bearer /, '') ?? '', input: admittedInput, requestHeaders });
                    if (params.onAdmittedSpawn) return params.onAdmittedSpawn(spawn);
                    if (socketBoundary.refusal) throw socketBoundary.refusal;
                    return socketBoundary.result ?? { type: 'error', code: 'spawn_failed', retryable: false };
                },
            });
            sessionCreationHttpBoundaries.set(new URL(targetProfile.serverUrl).origin, boundary);
            if (accountMode === 'e2ee' && params.useEncryptedMachineRow) {
                await sync!.refreshMachinesThrottled({ force: true });
                await vi.waitFor(() => expect(storage.getState().machines[machine.id]?.storageMode).toBe('e2ee'));
                return;
            }
            const machines = [createHydratedPlainMachineFixture({ id: machine.id, accountId: parseToken(targetCredentials.token),
                machine: boundary.machineProjection })];
            if (params.additionalMachine) {
                machines.push(createHydratedPlainMachineFixture({
                    id: params.additionalMachine.id, accountId: parseToken(targetCredentials.token),
                    machine: createMachineFixture({
                        ...machine, ...params.additionalMachine.overrides, id: params.additionalMachine.id,
                        metadata: { ...machine.metadata!, host: params.additionalMachine.host, displayName: params.additionalMachine.host },
                    }),
                }));
            }
            machineHttpSnapshots.set(new URL(targetProfile.serverUrl).origin, machines);
            storage.getState().applyMachines(machines, true, { sourceServerId: params.targetServerId });
        }
    }

    async function renderProductionCreateCaller(params: Parameters<typeof arrangeProductionCreateBoundary>[0] & Readonly<{
        draftId?: string;
        beforeMount?: () => Promise<void>;
        mountTemporaryController?: boolean;
        mountWorkflowComposer?: boolean;
        currentRecord?: { recordRef: { kind: string; id: string }; recordScope: { serverId: string; accountId: string } };
        dockedHost?: import('../navigation/newSessionHost').NewSessionEmbeddedHost;
        launchHandOffRef?: React.MutableRefObject<(() => void) | null>;
        projectContext?: NonNullable<Parameters<typeof useNewSessionScreenModel>[0]>['projectContext'];
        submissionCheckout?: NonNullable<Parameters<typeof useNewSessionScreenModel>[0]>['submissionCheckout'];
    }>) {
        await arrangeProductionCreateBoundary(params);
        await params.beforeMount?.();
        const draftId = params.draftId ?? crypto.randomUUID();
        const activeProfile = profiles.getServerProfileById(params.activeServerId);
        if (!activeProfile) throw new Error('Creation fixture has no active Home profile');
        const credentials = await TokenStorage.getCredentialsForServerUrl(activeProfile.serverUrl, { serverId: params.activeServerId });
        if (!credentials) throw new Error('Creation fixture has no active Home credentials');
        const { NewSessionEmbeddedHostProvider } = await import('../navigation/newSessionHost');
        const workflow = params.mountWorkflowComposer ? await import('./useNewSessionWorkflowStart') : null;
        const Context = workflow || params.currentRecord
            ? await (await import('@/dev/testkit/harness/mountedCurrentUiContext')).createMountedCurrentUiContextWrapper() : React.Fragment;
        const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        function ActiveRecord() {
            usePublishCurrentUiContext(params.currentRecord ?? null);
            return null;
        }
        function useModel() {
            const model = useNewSessionScreenModel({
                draftId: params.draftId ?? draftId, projectContext: params.projectContext, launchHandOffRef: params.launchHandOffRef,
                ...(params.submissionCheckout ? { submissionCheckout: params.submissionCheckout,
                    fixedDirectoryIntent: { kind: 'path', path: params.submissionCheckout.rootPath } } : {}),
            });
            // Mount the same controller and imperative handoff as the launch
            // surface; this fixture omits presentation, not preparation logic.
            if (params.mountTemporaryController) {
                if (!model.temporaryComputerLaunch) throw new Error('Missing production temporary launch input');
                const controller = useTemporaryComputerLaunch(model.temporaryComputerLaunch.input);
                React.useImperativeHandle(model.temporaryComputerLaunch.controlRef, () => controller, [controller]);
            }
            return model;
        }
        function useWorkflowModel() {
            const model = useModel();
            if (!workflow || model.variant !== 'simple') throw new Error('Expected the real simple Workflow composer');
            return { ...model, workflow: workflow.useNewSessionWorkflowStart({ panelProps: model.simpleProps, prompt: model.simpleProps.promptStore }) };
        }
        type Fixture = ReturnType<typeof useModel> & { workflow: ReturnType<typeof useWorkflowModel>['workflow'] | null };
        const useFixture: () => Fixture = workflow ? useWorkflowModel : () => ({ ...useModel(), workflow: null });
        return await renderHook(useFixture, {
            wrapper: ({ children }) => (
                <InjectedAuthProvider credentials={credentials}>
                    <Context>{params.currentRecord ? <ActiveRecord /> : null}{params.dockedHost
                        ? <NewSessionEmbeddedHostProvider host={params.dockedHost}>{children}</NewSessionEmbeddedHostProvider>
                        : children}</Context>
                </InjectedAuthProvider>
            ),
        });
    }

    function readProductionCreateAction(model: ReturnType<Awaited<ReturnType<typeof renderProductionCreateCaller>>['getCurrent']>) {
        return model.variant === 'simple'
            ? model.simpleProps.handleCreateSession
            : model.wizardProps.footer.handleCreateSession;
    }

    /** Why a start failed is said on the line above the composer that still holds the text, not in a dialog. */
    function readStartFailure(model: ReturnType<Awaited<ReturnType<typeof renderProductionCreateCaller>>['getCurrent']>) {
        const line = (model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer).connectionStatus;
        const details = [line?.action, line?.secondaryAction].find(action => action?.label === 'approvals.technicalDetails');
        return details ? line : null;
    }

    let homeA!: ServerProfile;
    let homeB!: ServerProfile;
    let homeAScopeId = '';
    let homeBScopeId = '';
    let homeAToken = '';
    let homeBToken = '';

    async function arrangeHomeB() {
        const { adoptHomeProfileWithCredentials } = await import('@/sync/domains/server/adoptHomeProfile');
        homeBToken = tokenFor('account-b');

        homeB = await adoptHomeProfileWithCredentials({
                descriptor: {
                    v: 1,
                    homeServerIdentityId: 'srv_home_b',
                    canonicalServerUrl: 'https://home-b.example.test',
                    revision: 1,
                    endpoints: [{ kind: 'https', url: 'https://home-b.example.test' }],
                },
                source: 'account-directory',
                preserveUserLabel: true,
                credentials: { token: homeBToken },
        });
        homeBScopeId = profiles.resolveServerProfileScopeId(homeB);
    }

    // Expo's screen SDK chooses its layout effect at import time. Start the real
    // router in a browser before the Node-only cases load any of its modules.
    it('leaves a cold Machine picker for a Project without remounting it in an options loop', async () => {
        const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
        const browser = await installBrowserRuntimeForTests({ url: 'https://happier.test/new/pick/machine' });
        try {
            ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
            routeBoundary.params = { serverId: homeAScopeId };
            const { default: MachinePickerScreen } = await import('@/app/(app)/new/pick/machine');
            const { createRootStackRouteOptions } = await import('@/components/navigation/root/rootStackRouteOptions');
            const { ExpoRoot } = await import('expo-router/build/ExpoRoot');
            const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
            const { withLayoutContext } = await import('expo-router/build/layouts/withLayoutContext');
            const { createNavigatorFactory, useNavigationBuilder, StackRouter } = await import('expo-router/build/react-navigation/core/index');
            const { splitWebRouteModalState } = await import('@/components/navigation/root/routeModal/routeModalPresentation');
            const options = createRootStackRouteOptions('auto');
            let leavePicker: (() => void) | undefined;
            let publishPickerOptions: ((options: Record<string, unknown>) => void) | undefined;
            let pickerOptions: object | undefined;
            let optionWrites = 0;
            function Navigator(props: Parameters<typeof useNavigationBuilder>[1]) {
                const { state, descriptors, navigation, NavigationContent } = useNavigationBuilder(StackRouter, props);
                leavePicker = () => navigation.navigate('project');
                const pickerRoute = state.routes.find(route => route.name === 'new/pick/machine');
                const picker = pickerRoute ? descriptors[pickerRoute.key] : undefined;
                publishPickerOptions = picker && ((options) => picker.navigation.setOptions(options));
                pickerOptions = picker?.options;
                // These are the web root stack's actual partitions. Crossing partitions
                // unmounts SceneView, which clears dynamically installed options.
                const { pageRoutes: cards, modalRoutes: overlays } = splitWebRouteModalState(state, route => descriptors[route.key]!.options);
                return <NavigationContent>
                    <View key="cards">{cards.map(route => <React.Fragment key={route.key}>{descriptors[route.key]!.render()}</React.Fragment>)}</View>
                    <View key="overlays">{overlays.map(route => <React.Fragment key={route.key}>{descriptors[route.key]!.render()}</React.Fragment>)}</View>
                </NavigationContent>;
            }
            const Stack = withLayoutContext(createNavigatorFactory(Navigator)().Navigator);
            function RootLayout() {
                return <Stack initialRouteName="new/pick/machine">
                    <Stack.Screen name="new/pick/machine" options={options['new/pick/machine']} />
                    <Stack.Screen name="project" />
                </Stack>;
            }
            const context = getMockContext({ _layout: RootLayout, 'new/pick/machine': { default: MachinePickerScreen },
                project: () => <View testID="project-destination" /> });
            routeBoundary.setPickerOptions = (options) => {
                optionWrites++;
                publishPickerOptions!(options);
            };
            const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
                <ExpoRoot context={context} location={new URL('https://happier.test/new/pick/machine')} />
            </InjectedAuthProvider>);
            try {
                expect(screen.findByTestId('new-session-picker-route-frame')).toBeTruthy();
                await vi.waitFor(() => expect(pickerOptions).toMatchObject({ title: 'newSession.selectMachineTitle' }));
                const callsBeforeNavigation = optionWrites;
                expect(callsBeforeNavigation).toBeGreaterThan(0);
                await act(async () => { leavePicker!(); });
                expect(screen.findByTestId('project-destination')).toBeTruthy();
                // One real focus change may update chrome; it cannot remount a picker
                // repeatedly after its modal has left the visible stack.
                expect(optionWrites - callsBeforeNavigation).toBeLessThanOrEqual(1);
            } finally { await screen.unmount(); }
        } finally {
            routeBoundary.setPickerOptions = undefined;
            browser.restore();
        }
    });

    it('reveals the cold /new loading rows when its exact draft read is pending and Home becomes unavailable', async () => {
        const draftId = '00000000-0000-4000-8000-000000000920';
        const heldRead = createDeferred<void>();
        const heldList = createDeferred<void>();
        const requestedDraft = createDeferred<unknown>();
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: true } } } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = async (url, init) => {
            const path = new URL(url).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities,
                    serverIdentity: { serverIdentityId: profiles.getActiveServerSnapshot().serverId } } });
            if (path === '/v2/account/session-drafts/list') { await heldList.promise; return Response.json({ items: [] }); }
            if (path === '/v2/account/session-drafts/read') {
                requestedDraft.resolve(JSON.parse(String(init?.body)).address);
                await heldRead.promise;
                return Response.json({ status: 'absent' });
            }
            return coreHttp(path);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('cold-new-session', { applyConnectionManager: true }));
        routeBoundary.params = { draftId };
        const { default: NewSessionRoute } = await import('@/app/(app)/new/index');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { finishLaunchCurtain, holdLaunchCurtain, useLaunchCurtainState } = await import('@/boot/launchCurtain');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { readHomeShownUnavailable } = await import('@/components/navigation/connectionStatus/HomeReachabilityGate');
        const { publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        publishAppliedActiveServerRuntimeAvailability(true);
        storage.setState({ endpointStatus: 'online', endpointReason: null, socketStatus: 'connected', syncError: null });

        // The HTML poster initializes the real curtain in this otherwise DOM-free fixture.
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        vi.stubGlobal('document', { documentElement: { classList: { contains: (name: string) => name === 'launch-planet' } } });
        const releaseShell = holdLaunchCurtain();
        if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
        else Reflect.deleteProperty(globalThis, 'document');

        function CurtainProbe() {
            return React.createElement('CurtainProbe', { state: useLaunchCurtainState() });
        }
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <NewSessionRoute />
            <CurtainProbe />
        </InjectedAuthProvider>);
        const curtain = () => screen.root.findByType('CurtainProbe').props.state;
        try {
            expect(curtain()).toBe('up');
            await expect(requestedDraft.promise).resolves.toEqual({ kind: 'newSession', draftId });
            expect(readHomeShownUnavailable(homeAScopeId)).toBe(false);
            expect(screen.findHostByTestId('workspace-destination-body-loading')).not.toBeNull();
            expect(screen.root.findAllByType(AgentInput)).toHaveLength(0);
            releaseShell();
            await flushHookEffects({ frames: 2, cycles: 1 });
            expect(curtain()).toBe('up');

            await act(async () => {
                storage.setState({ endpointStatus: 'offline', endpointReason: null, socketStatus: 'disconnected' });
            });
            expect(readHomeShownUnavailable(homeAScopeId)).toBe(true);
            await flushHookEffects({ frames: 2, cycles: 1 });
            expect(curtain()).toBe('leaving');
            await act(async () => { finishLaunchCurtain(); });
            expect(curtain()).toBe('gone');
            expect(screen.findHostByTestId('workspace-destination-body-loading')).not.toBeNull();
            expect(screen.root.findAllByType(AgentInput)).toHaveLength(0);

            await act(async () => {
                storage.setState({ endpointStatus: 'online', endpointReason: null, socketStatus: 'connected', syncError: null });
                heldRead.resolve();
            });
            await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
            expect(screen.findHostByTestId('workspace-destination-body-loading')).toBeNull();
            expect(curtain()).toBe('gone');
        } finally {
            releaseShell();
            heldRead.resolve();
            heldList.resolve();
            await screen.unmount();
            finishLaunchCurtain();
        }
    });

    it('opens an answering-client authoring seed on its exact target instead of a remembered directory', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => coreHttp(new URL(url).pathname);
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('answering-client-authoring'));
        const { storage } = await import('@/sync/domains/state/storage');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { openSessionAuthoringDraft } = await import('@/sync/ops/actions/sessionAuthoringOpenAction');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const machines = ['remembered-machine', 'machine-b'].map(id => createMachineFixture({ id }));
        machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, machines);
        storage.getState().applyMachines(machines, true, { sourceServerId: homeAScopeId });
        storage.getState().applySettingsLocal({ recentMachinePaths: [{ machineId: 'remembered-machine', path: '/retained/other-project' }] });
        const opened = await openSessionAuthoringDraft({ input: { seed: { prompt: 'Inspect this checkout',
            placement: { kind: 'exactTarget', serverId: homeAScopeId, machineId: 'machine-b', directory: '/requested/checkout' },
        } }, context: { surface: 'cli', serverId: homeAScopeId, runtimeAccountId: 'account-a' } });
        expect(opened.kind).toBe('opened');
        if (opened.kind !== 'opened') throw new Error('Authoring did not open');
        const route = routeBoundary.push.mock.calls.at(-1)?.[0] as { params: Record<string, string> };
        expect(route.params.draftId).toBe(opened.draftId);
        routeBoundary.params = route.params;
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId: route.params.draftId });
        try {
            const model = hook.getCurrent();
            const machine = model.variant === 'wizard' ? model.wizardProps.machine : model.simpleProps;
            expect(machine).toMatchObject({ selectedMachineId: 'machine-b', selectedPath: '/requested/checkout' });
            expect(readNewSessionDraftFromRepository({ scope: { serverId: homeAScopeId, accountId: 'account-a' }, draftId: opened.draftId }))
                .toMatchObject({ selectedMachineId: 'machine-b', selectedPath: '/requested/checkout', input: 'Inspect this checkout' });
            expect(sessionSpawnCalls()).toEqual([]);
        } finally { await hook.unmount(); }
    });

    it.each(['standalone', 'task-linked'] as const)('submits the %s Review handover from its seeded composer after choosing a place', async (kind) => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const reviewId = 'review-to-continue';
        const { bindHomeDomainActionHttpRequestV1 } = await import('@happier-dev/protocol/actions/homeDomainActionFamily');
        const readReview = bindHomeDomainActionHttpRequestV1('review.get', { reviewId });
        const reviewReads: unknown[] = [];
        sessionHttpBoundary = (url, init) => {
            const path = new URL(url).pathname;
            if (path === readReview.path && init?.method === readReview.method) {
                reviewReads.push(JSON.parse(String(init.body)));
                return Response.json({ error: 'review_not_found' }, { status: 404 });
            }
            return coreHttp(path);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`review-handover-${kind}`, { applyConnectionManager: true }));
        const { openSessionAuthoringSeed } = await import('@/sync/ops/actions/openSessionAuthoringSeed');
        const { reviewHandoverRecord } = await import('@/components/reviews/handover/reviewHandover');
        const { deriveSessionRecordAssociationKeyV1 } = await import('@happier-dev/protocol/sessions/listing/recordHistory');
        const { setNewSessionPickerReturnParams } = await import('../navigation/setNewSessionPickerReturnParams');
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const record = reviewHandoverRecord(reviewId, 2);
        const prompt = 'Follow up on the Review findings';
        const task = { ownerAccountId: 'task-owner', taskId: 'task-that-returned-the-result' };
        const reviewHandover = { reviewId, roundOrdinal: 2, task };
        const open = { seed: { prompt }, recordAssociation: record, scope, isCurrent: () => true,
            ...(kind === 'task-linked' ? { reviewHandover } : {}) };
        const opened = await openSessionAuthoringSeed(open);
        if (opened.kind !== 'opened') throw new Error(`The authoring Action did not open the draft: ${JSON.stringify(opened)}`);
        const route = routeBoundary.push.mock.calls.at(-1)?.[0] as { params: Record<string, string> };
        const { dataId, ...reopenedDraftParams } = route.params;
        routeBoundary.params = kind === 'task-linked' ? reopenedDraftParams : { ...reopenedDraftParams, dataId };
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId: opened.draftId });
        try {
            expect(sessionSpawnCalls()).toEqual([]);
            const directory = '/reviewed/checkout';
            const target = { serverId: homeAScopeId, machineId: 'machine-b' };
            setNewSessionPickerReturnParams({
                navigation: { getState: () => ({ index: 1, routes: [
                    { key: 'composer', name: '(app)/new/index' }, { key: 'picker', name: '(app)/new/pick/machine' },
                ] }), dispatch: event => { routeBoundary.params = { ...routeBoundary.params, ...event.payload.params }; } },
                router: { replace: routeBoundary.replace }, currentParams: routeBoundary.params,
                routeParams: { machineId: target.machineId, spawnServerId: target.serverId, directoryKind: 'path', directory },
                authoringExecutionTarget: { kind: 'machine', target },
            });
            await hook.rerender();
            await vi.waitFor(() => {
                const model = hook.getCurrent();
                expect(model.variant === 'wizard' ? model.wizardProps.machine : model.simpleProps)
                    .toMatchObject({ selectedMachineId: target.machineId, selectedPath: directory });
            });
            await act(async () => { await readProductionCreateAction(hook.getCurrent())(); });
            if (kind === 'task-linked') {
                // A stale Review must refuse in the linked Start before the birth or first turn.
                const failure = readStartFailure(hook.getCurrent());
                [failure?.action, failure?.secondaryAction]
                    .find(action => action?.label === 'approvals.technicalDetails')?.onPress();
                expect(reviewReads).toEqual([readReview.body]);
                expect(modalBoundary.alert).toHaveBeenCalledWith(
                    'approvals.technicalDetails', expect.stringContaining('review_not_found'),
                );
                expect(sessionSpawnCalls()).toEqual([]);
            } else {
                expect(reviewReads).toEqual([]);
                expect(sessionSpawnCalls()).toHaveLength(1);
                expect(sessionSpawnCalls()[0]?.input).toMatchObject({
                    executionTarget: target, directory: { kind: 'path', path: directory }, initialInput: { text: prompt },
                    recordAssociationKey: deriveSessionRecordAssociationKeyV1({ accountId: scope.accountId, record }),
                });
            }
        } finally { await hook.unmount(); }
    });

    it.each([
        { mode: 'plain', refused: false },
        { mode: 'plain', refused: true },
        { mode: 'e2ee', refused: false },
    ] as const)('associates the Studio build from Composer Send on a $mode Account, refused=$refused', async ({ mode, refused }) => {
        const { createPluginOpenNewSessionHandler } = await import('@/components/plugins/surfaces/pluginOpenNewSessionHostApi');
        const { deriveSessionRecordAssociationKeyV1, SessionRecordHistoryRequestV1Schema, SESSION_RECORD_HISTORY_PATH_V1 } =
            await import('@happier-dev/protocol/sessions/listing/recordHistory');
        const { loadRecordSessionHistory } = await import('@/sync/domains/session/listing/recordHistory');
        const { createLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { createConnectedPurposeCatalogHttpBoundary } = await import('@/dev/testkit/harness/connectedAccountCatalogBoundary');
        const { deriveAccountMachineKeyFromRecoverySecret } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { setNewSessionPickerReturnParams } = await import('../navigation/setNewSessionPickerReturnParams');
        const secret = mode === 'e2ee' ? new Uint8Array(32).fill(17) : undefined;
        const accountContentKey = secret ? deriveAccountMachineKeyFromRecoverySecret(secret) : undefined;
        const recoverySecret = secret ? Buffer.from(secret).toString('base64url') : undefined;
        if (secret) {
            const { Encryption } = await import('@/sync/encryption/encryption');
            const { MachineEncryption } = await import('@/sync/encryption/machineEncryption');
            const { EncryptionCache } = await import('@/sync/encryption/encryptionCache');
            const fixtureEncryption = await Encryption.create(secret);
            socketBoundary.machineRpcCipher = new MachineEncryption('machine-b', await fixtureEncryption.openEncryption(null), new EncryptionCache());
        }
        const purposes = createConnectedPurposeCatalogHttpBoundary({ mode, material: secret ? { type: 'legacy', secret } : null });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const record = { kind: 'happier.design/design-build', id: 'work' };
        const refine = { kind: 'happier.design/design-work', id: record.id };
        const refineSession = { sessionId: 'refinement-session', createdAt: 1 };
        const buildSession = { sessionId: 'first-builder', createdAt: 2 };
        const key = (record: { kind: string; id: string }) => deriveSessionRecordAssociationKeyV1({ accountId: 'account-a', record, accountContentKey });
        sessionHttpBoundary = async (url, init) => {
            const path = new URL(url).pathname;
            if (path === purposes.path) return purposes.handle(url, init);
            if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness' && secret) return Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret }));
            if (path === '/v1/account/project-rows/list' && secret) return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
            if (secret && path.startsWith('/v1/machines')) {
                const response = await sessionCreationHttpBoundaries.get(new URL(url).origin)?.handle(new URL(url), init);
                if (response) return response;
            }
            if (path === SESSION_RECORD_HISTORY_PATH_V1) {
                const { associationKey } = SessionRecordHistoryRequestV1Schema.parse(JSON.parse(String(init?.body)));
                const input = sessionSpawnCalls()[0]?.input;
                const accepted = socketBoundary.result?.type === 'success'
                    && typeof input === 'object' && input !== null
                    && 'recordAssociationKey' in input && input.recordAssociationKey === associationKey;
                return Response.json({ sessions: associationKey === key(refine) ? [refineSession] : accepted ? [buildSession] : [], nextCursor: null });
            }
            return coreHttp(path);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('design-first-build', { applyConnectionManager: true, recoverySecret }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const prompt = 'Build the attached design';
        const isCurrent = () => true;
        const handle = createPluginOpenNewSessionHandler({
            pluginId: 'happier.design', contributionLocalId: 'studio', isCurrent,
            accountLifetime: { scope, isCurrent, onRetire: () => ({ dispose() {} }) },
            executeSelectedOperation: async () => { throw new Error('No selected operation'); },
        });
        expect(await handle({ prompt, record })).toBeNull();
        expect(await loadRecordSessionHistory({ scope, record })).toEqual({ sessions: [], nextCursor: null });
        const route = routeBoundary.push.mock.calls.at(-1)?.[0] as { params: Record<string, string> };
        routeBoundary.params = route.params;
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId: route.params.draftId, useEncryptedMachineRow: mode === 'e2ee' });
        try {
            expect(sessionSpawnCalls()).toEqual([]);
            const directory = '/reviewed/checkout';
            const target = { serverId: homeAScopeId, machineId: 'machine-b' };
            setNewSessionPickerReturnParams({
                navigation: { getState: () => ({ index: 1, routes: [
                    { key: 'composer', name: '(app)/new/index' }, { key: 'picker', name: '(app)/new/pick/machine' },
                ] }), dispatch: event => { routeBoundary.params = { ...routeBoundary.params, ...event.payload.params }; } },
                router: { replace: routeBoundary.replace }, currentParams: routeBoundary.params,
                routeParams: { machineId: target.machineId, spawnServerId: target.serverId, directoryKind: 'path', directory },
                authoringExecutionTarget: { kind: 'machine', target },
            });
            await hook.rerender();
            await vi.waitFor(() => {
                const model = hook.getCurrent();
                expect(model.variant === 'wizard' ? model.wizardProps.machine : model.simpleProps)
                    .toMatchObject({ selectedMachineId: target.machineId, selectedPath: directory });
            });
            socketBoundary.result = refused ? { type: 'error', code: 'spawn_failed', retryable: false } : {
                type: 'success', disposition: 'created', sessionId: buildSession.sessionId,
                executionTarget: target, organizationPlacement: { folderId: null, tagIds: [] },
                initialInput: { status: 'accepted', localId: 'build-input' },
            };
            await act(async () => { await readProductionCreateAction(hook.getCurrent())(); });
            expect(sessionSpawnCalls(),
                JSON.stringify({ status: readStartFailure(hook.getCurrent())?.text, alerts: modalBoundary.alert.mock.calls }),
            ).toHaveLength(1);
            expect(sessionSpawnCalls()[0]?.input).toMatchObject({
                executionTarget: target, directory: { kind: 'path', path: directory }, initialInput: { text: prompt },
                recordAssociationKey: key(record),
            });
            if (refused) await vi.waitFor(() => expect(readStartFailure(hook.getCurrent())).not.toBeNull());
            expect(await loadRecordSessionHistory({ scope, record })).toEqual({
                sessions: refused ? [] : [{ ...buildSession, serverId: scope.serverId }], nextCursor: null,
            });
            expect(await loadRecordSessionHistory({ scope, record: refine })).toEqual({
                sessions: [{ ...refineSession, serverId: scope.serverId }], nextCursor: null,
            });
        } finally { await hook.unmount(); }
    });

    it.each(['its own computer', 'another own computer', 'a shared computer', 'a shared computer that takes copies', 'a nameless owner’s computer that takes copies'] as const)('chooses an SSH Project copy on %s in Where', async (place) => {
        const takesCopies = place.endsWith('takes copies');
        const ownerName = place.startsWith('a nameless') ? '' : 'Owner';
        const sharedDestination = takesCopies || place === 'a shared computer';
        const otherDestination = place !== 'its own computer';
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => coreHttp(new URL(url).pathname);
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('managed-project-controller-copy'));
        const { storage } = await import('@/sync/domains/state/storage');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { seedNewSessionDraftV1 } = await import('../newSessionDraftSeed');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const controller = createMachineFixture({ id: 'controller', activeAt: Date.now(), ...(takesCopies ? { operationProtocolCapabilities: {},
            access: { custodian: { accountId: scope.accountId, displayName: 'Me' }, role: 'manage' as const, resourceMode: 'plain' as const, accessState: 'ready' as const } } : {}) });
        const target = { serverId: homeAScopeId, machineId: controller.id };
        const otherMachine = createMachineFixture({
            id: 'other-copy-destination', activeAt: Date.now(), isShared: sharedDestination,
            ...(takesCopies ? { accessClass: 'restricted' as const, operationProtocolCapabilities: {} } : {}),
            access: { custodian: sharedDestination ? { accountId: 'owner-account', displayName: ownerName }
                : { accountId: scope.accountId, displayName: 'Me' },
                role: sharedDestination ? 'use' : 'manage', resourceMode: 'plain', accessState: 'ready' },
        });
        const machines = [controller, otherMachine];
        const destination = otherDestination ? { ...target, machineId: otherMachine.id } : target;
        const workspace = {
            v: 2 as const, kind: 'managed' as const, serverId: homeAScopeId,
            workspaceId: 'ssh-project-checkout', managedId: 'ssh-guest', rootPath: '/guest/project',
            controller: { machineId: controller.id, installationId: 'controller-installation' },
        };
        machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, machines);
        storage.getState().applyMachines(machines, true, { sourceServerId: homeAScopeId });
        storage.getState().applySettingsLocal({ useEnhancedSessionWizard: false });
        const draftId = seedNewSessionDraftV1({ scope, seed: {
            placement: { kind: 'exactTarget', ...target, directory: workspace.rootPath },
            origin: { kind: 'project', purpose: 'session', accountId: scope.accountId, workspace, page: 'overview' },
        } });
        routeBoundary.params = { draftId };
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        try {
            const model = hook.getCurrent();
            if (model.variant !== 'simple') throw new Error('Expected the simple composer');
            const renderPicker = model.simpleProps.machinePopover?.renderContent;
            if (typeof renderPicker !== 'function') throw new Error('Expected the production Where picker');
            const requestClose = vi.fn();
            const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
                {renderPicker({ requestClose, maxHeight: 420 })}
            </InjectedAuthProvider>);
            try {
                if (otherDestination) {
                    await screen.pressByTestIdAsync('new-session-remote-where-copy-other-machine');
                    const option = `new-session-machine-option:${otherMachine.id}`;
                    await vi.waitFor(() => expect(screen.findHostByTestId(option)).not.toBeNull());
                    await screen.pressByTestIdAsync(option);
                } else {
                    await screen.pressByTestIdAsync('new-session-machine-managed-project-copy');
                }
                expect(requestClose).toHaveBeenCalled();
                await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })?.sessionPlacement).toEqual({
                    kind: 'machine', target: destination, projectFilesSource: { kind: 'managed', workspace },
                    projectFiles: { kind: 'copy_once' },
                }));
                const current = hook.getCurrent();
                if (current.variant !== 'simple') throw new Error('Expected the simple composer');
                if (otherDestination) expect(current.simpleProps).toMatchObject({ selectedMachineId: otherMachine.id, selectedPath: '' });
                // Somebody else's computer can't read this person's folder, so the start says so instead of failing.
                const refusal = expect.stringContaining('sharedComputerCannotCopy');
                if (takesCopies) {
                    const note = ownerName ? 'copiesToOwner' : 'copiesToOwnerUnnamed';
                    const readSaid = () => {
                        const now = hook.getCurrent();
                        if (now.variant !== 'simple') throw new Error('Expected the simple composer');
                        const { text, reason } = now.simpleProps.connectionStatus ?? {};
                        return [text, reason].filter(Boolean).join('\n');
                    };
                    await vi.waitFor(() => expect(readSaid()).toMatch(new RegExp(`\\.${note}\\b`)));
                    expect(readSaid()).not.toContain('sharedComputerCannotCopy');
                    await act(async () => { current.simpleProps.sessionIsolation?.onProjectFilesChange?.({ kind: 'none' }); });
                    await vi.waitFor(() => expect(readSaid()).not.toContain('copiesToOwner'));
                } else if (sharedDestination) {
                    expect(current.simpleProps.connectionStatus).toMatchObject({ text: refusal, wrapText: true });
                    expect(current.simpleProps.canCreate).toBe(false);
                    expect(current.simpleProps.sessionIsolation?.remoteWorkspace).toBeNull();
                } else {
                    expect(current.simpleProps.connectionStatus?.text).not.toEqual(refusal);
                    expect(current.simpleProps.sessionIsolation?.remoteWorkspace).toMatchObject({ placement: 'copy' });
                }
                if (place === 'another own computer') {
                    const renderWhere = current.simpleProps.machinePopover?.renderContent;
                    if (typeof renderWhere !== 'function') throw new Error('Expected the production Where picker');
                    const where = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
                        {renderWhere({ requestClose, maxHeight: 420 })}
                    </InjectedAuthProvider>);
                    expect(where.findHostByTestId('new-session-remote-where-copy-other-machine')?.props.accessibilityState)
                        .toMatchObject({ checked: true });
                    await where.unmount();

                    const noFolder = 'path-selection-list:path-root:option:no-folder';
                    const renderFolders = async () => {
                        const now = hook.getCurrent();
                        if (now.variant !== 'simple') throw new Error('Expected the simple composer');
                        const renderPath = now.simpleProps.pathPopover?.renderContent;
                        if (typeof renderPath !== 'function') throw new Error('Expected the production folder picker');
                        return await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
                            {renderPath({ requestClose, maxHeight: 420 })}
                        </InjectedAuthProvider>);
                    };
                    // The row's ARIA owner may be an inner gridcell rather than its layout row.
                    const noFolderChosen = (list: Awaited<ReturnType<typeof renderFolders>>) => list.tree.root.findAll(node =>
                        typeof node.type === 'string' && node.props.id === noFolder && typeof node.props['aria-selected'] === 'boolean')[0]?.props['aria-selected'];
                    const readFolderChip = () => {
                        const now = hook.getCurrent();
                        return now.variant === 'simple' ? now.simpleProps.folderChipState : undefined;
                    };
                    expect(readFolderChip()).toEqual({ kind: 'folder', copied: true,
                        path: current.simpleProps.sessionIsolation?.remoteWorkspace?.rootPath });
                    const folders = await renderFolders();
                    expect(noFolderChosen(folders)).toBe(false);
                    await folders.pressByTestIdAsync(noFolder);
                    await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })?.sessionPlacement ?? {})
                        .not.toHaveProperty('projectFilesSource'));
                    await folders.unmount();
                    expect(readFolderChip()).toEqual({ kind: 'none' });
                    const withoutFolder = await renderFolders();
                    expect(noFolderChosen(withoutFolder)).toBe(true);
                    await withoutFolder.unmount();
                }
            } finally {
                await screen.unmount();
            }
        } finally {
            await hook.unmount();
        }
    });

    it.each(['offline', 'absent'] as const)('reopens a seeded authoring draft on its persisted exact placement when the Machine is %s', async (availability) => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => coreHttp(new URL(url).pathname);
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`reopened-authoring-${availability}`));
        const { storage } = await import('@/sync/domains/state/storage');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { openSessionAuthoringDraft } = await import('@/sync/ops/actions/sessionAuthoringOpenAction');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const remembered = createMachineFixture({ id: 'remembered-machine', activeAt: Date.now(), metadata: { homeDir: '/other/home' } });
        const target = createMachineFixture({ id: 'd4ac', activeAt: Date.now(), metadata: { homeDir: '/home/happier' } });
        const publishMachines = (machines: Machine[]) => {
            machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, machines);
            storage.getState().applyMachines(machines, true, { sourceServerId: homeAScopeId });
        };
        publishMachines([remembered, target]);
        storage.getState().applySettingsLocal({ recentMachinePaths: [{ machineId: remembered.id, path: '/other/checkout' }] });
        const opened = await openSessionAuthoringDraft({ input: { seed: {
            prompt: 'Help me set up this checkout for Happier.',
            placement: { kind: 'exactTarget', serverId: homeAScopeId, machineId: target.id, directory: '/home/happier/d-dd-ky' },
        } }, context: { surface: 'cli', serverId: homeAScopeId, runtimeAccountId: scope.accountId } });
        if (opened.kind !== 'opened') throw new Error('Authoring did not open');
        const route = routeBoundary.push.mock.calls.at(-1)?.[0] as { params: Record<string, string> };
        expect(route.params.draftId).toBe(opened.draftId);
        routeBoundary.params = route.params;
        const initial = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId: opened.draftId });
        try {
            const model = initial.getCurrent();
            expect(model.variant === 'wizard' ? model.wizardProps.machine : model.simpleProps)
                .toMatchObject({ selectedMachineId: target.id, selectedPath: '/home/happier/d-dd-ky' });
        } finally { await initial.unmount(); }
        publishMachines(availability === 'absent' ? [remembered]
            : [remembered, { ...target, active: false, activeAt: Date.now() - 10 * 60_000 }]);
        if (availability === 'offline') {
            const { recordMachineRequestFailed } = await import('@/sync/domains/machines/reachability/machineReachability');
            recordMachineRequestFailed({ ...scope, machineId: target.id });
        }
        resetSessionDraftRepositoryForTests();
        // A saved /new?draftId= entrance has no one-shot placement or temp-data carrier.
        routeBoundary.params = { draftId: opened.draftId };
        const reopened = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId: opened.draftId });
        try {
            const model = reopened.getCurrent();
            expect(model.variant === 'wizard' ? model.wizardProps.machine : model.simpleProps)
                .toMatchObject({ selectedMachineId: target.id, selectedPath: '/home/happier/d-dd-ky' });
            expect(readNewSessionDraftFromRepository({ scope, draftId: opened.draftId }))
                .toMatchObject({ selectedMachineId: target.id, selectedPath: '/home/happier/d-dd-ky',
                    executionTarget: { kind: 'machine', target: { serverId: homeAScopeId, machineId: target.id } } });
            await act(async () => {
                const { recordMachineRequestSucceeded } = await import('@/sync/domains/machines/reachability/machineReachability');
                recordMachineRequestSucceeded({ ...scope, machineId: target.id });
                publishMachines([remembered, target]);
            });
            const reconnected = reopened.getCurrent();
            expect(reconnected.variant === 'wizard' ? reconnected.wizardProps.machine : reconnected.simpleProps)
                .toMatchObject({ selectedMachineId: target.id, selectedPath: '/home/happier/d-dd-ky' });
            expect(sessionSpawnCalls()).toEqual([]);
        } finally { await reopened.unmount(); }
    });

    it.each(['send', 'route-send', 'manual-send', 'preset-renamed', 'preset-renamed-reopened', 'preset-edited',
        'home-preset-renamed', 'home-preset-resized', 'home-preset-setup-changed', 'preset-read-pending', 'preset-read-pending-changed',
        'preset-read-superseded', 'preset-read-superseded-changed', 'preset-read-cancelled', 'workflow-preset-renamed', 'workflow-preset-renamed-after-ended', 'session-preset-renamed-after-ended', 'preset-read-pending-failed', 'preset-read-failed', 'preset-read-deleted', 'use', 'cancel', 'cancel-start', 'start-refused', 'start-refused-project-open', 'start-refused-then-unreachable', 'start-refused-then-stopped', 'start-refused-then-sleeping', 'prewarm-send', 'prewarm-response-lost', 'home-handed-back',
        'instructions-one-off', 'instructions-preset', 'instructions-after-enrollment', 'instructions-replay', 'encrypted-project-preset',
        'encrypted-personal-preset-renamed', 'provider-all-machines', 'provider-first-send',
        'provider-retry-before-home', 'provider-retry-write', 'provider-off-after-write',
        'instructions-cancel', 'instructions-failure'] as const)('continues a managed Machine receipt through the real composer (%s)', async intent => {
        const ownProvider = intent.startsWith('provider-');
        const allMachines = intent === 'provider-all-machines';
        const providerRetryBeforeHome = intent === 'provider-retry-before-home';
        const providerRetryWrite = intent === 'provider-retry-write';
        const providerOffAfterWrite = intent === 'provider-off-after-write';
        const withInstructions = intent.startsWith('instructions-');
        const appStartsAfterEnrollment = intent === 'instructions-after-enrollment';
        const encryptedProjectPreset = intent === 'encrypted-project-preset';
        const workflowRetryAfterEnded = intent === 'workflow-preset-renamed-after-ended';
        const workflowPreset = intent === 'workflow-preset-renamed' || workflowRetryAfterEnded;
        const sessionRetryAfterEnded = intent === 'session-preset-renamed-after-ended';
        const presetRetryAfterEnded = workflowRetryAfterEnded || sessionRetryAfterEnded;
        const personalEncryptedPreset = intent === 'encrypted-personal-preset-renamed';
        const encryptedPreset = intent.startsWith('home-preset-') || personalEncryptedPreset;
        const presetRenamed = intent === 'preset-renamed' || intent === 'preset-renamed-reopened' || workflowPreset || sessionRetryAfterEnded || personalEncryptedPreset;
        const supersededRead = intent.startsWith('preset-read-superseded') || intent === 'preset-read-cancelled';
        const presetEdited = intent === 'preset-edited';
        const replays = intent === 'instructions-replay';
        const homePreset = intent.startsWith('home-preset-');
        const reopenedBeforeRead = intent.startsWith('preset-read-');
        const presetStart = intent === 'instructions-preset' || appStartsAfterEnrollment || presetRenamed || presetEdited
            || replays || homePreset || reopenedBeforeRead || encryptedProjectPreset || ownProvider;
        const cancelsBeforeAcquisition = intent === 'instructions-cancel';
        const secret = appStartsAfterEnrollment || encryptedPreset || encryptedProjectPreset ? new Uint8Array(32).fill(17) : null;
        const { createLegacyAccountEncryptionCurrentnessFixture, createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { createConnectedPurposeCatalogHttpBoundary } = await import('@/dev/testkit/harness/connectedAccountCatalogBoundary');
        const { Encryption } = await import('@/sync/encryption/encryption');
        const encryption = secret ? await Encryption.create(secret) : undefined;
        const purposes = secret ? createConnectedPurposeCatalogHttpBoundary({ mode: 'e2ee', material: { type: 'legacy', secret } }) : null;
        let sealingCurrentness: Awaited<ReturnType<typeof createSealingLegacyAccountEncryptionCurrentnessFixture>> | undefined;
        const encryptionHttp = (url: string, init?: RequestInit) => {
            if (!secret) return null;
            const { pathname: path, searchParams } = new URL(url);
            if (path === purposes?.path) return purposes.handle(url, init);
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') {
                return Response.json(searchParams.get('recipient') === 'seal' && sealingCurrentness
                    ? sealingCurrentness : createLegacyAccountEncryptionCurrentnessFixture({ secret }));
            }
            if (path === '/v1/account/project-rows/list') return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
            return null;
        };
        const fixtureHttp = async (url: string, init?: RequestInit) => {
            if (workflowPreset && ['/v1/features', '/v1/features/authenticated'].includes(new URL(url).pathname)) {
                const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
                const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } });
                return Response.json({ ...features, capabilities: { ...features.capabilities,
                    serverIdentity: { serverIdentityId: homeA?.serverIdentityId ?? null } } });
            }
            return encryptionHttp(url, init);
        };
        sessionHttpBoundary = fixtureHttp;
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(
            appStartsAfterEnrollment ? 'FIX30-INSTRUCTIONS-E2EE' : 'FIX30-COMPOSER-START',
            { applyConnectionManager: true, ...(secret ? { recoverySecret: Buffer.from(secret).toString('base64url') } : {}) },
        ));
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createMachineFixture, flushHookEffects } = await import('@/dev/testkit');
        const { createManagedMachineSelectionDraft, managedMachinePresetOrigin } = await import('@/sync/domains/state/newSessionManagedMachineDraft');
        const { createMachinePresetCollectionClient } = await import('@/sync/ops/machines/machinePresetCollectionClient');
        const { ManagedMachineReadSnapshotV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
        const { createDefaultCollectionSpaceV1 } = await import('@happier-dev/protocol/collections/spaces/collectionSpacesV1');
        const { SessionOrganizationSnapshotResponseSchema } = await import('@happier-dev/protocol/sessions/organization/snapshot');
        const { seedNewSessionDraftV1 } = await import('../newSessionDraftSeed');
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        if (encryptedPreset && secret) {
            const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
            const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
            const { projection } = await makeSignedAccountResourceRecipient({
                homeId: homeA.serverIdentityId!, accountId: scope.accountId, recoverySecret: secret,
                pqSigningSeed: deriveAccountSigningSeedV2(secret),
            });
            sealingCurrentness = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret }), ...projection };
        } else if (secret) sealingCurrentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({
            secret, homeId: homeA.serverIdentityId!, accountId: scope.accountId,
        });
        const spaceMembership = { spaceId: 'managed-captured-space', spaceSettingsTarget: scope };
        const catalog = { v: 1 as const, spaces: [{ ...createDefaultCollectionSpaceV1('sessionWork'),
            id: spaceMembership.spaceId, membership: { mode: 'manual_only' as const, tags: [{ ...scope, tagId: 'managed-space-tag' }] } }] };
        if (!appStartsAfterEnrollment) {
            accountHttpSettings = { collectionSpacesV1: catalog };
            storage.getState().applySettingsLocal({ collectionSpacesV1: catalog });
        }
        const projectOrigin = encryptedProjectPreset ? {
            kind: 'project', purpose: 'session', accountId: scope.accountId, page: 'overview',
            workspace: { serverId: homeA.serverIdentityId!, workspaceId: 'original-project', machineId: 'machine-b', rootPath: '/workspace/project' },
        } as const : undefined;
        const draftId = seedNewSessionDraftV1({ scope, seed: appStartsAfterEnrollment ? { sessionName: 'Guest session' }
            : { spaceMembership, ...(projectOrigin ? { origin: projectOrigin } : {}) } });
        if (!draftId) throw new Error('Expected captured managed draft');
        const seeded = readNewSessionDraftFromRepository({ scope, draftId });
        if (!seeded) throw new Error('Expected retained managed draft');
        const { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
            ProviderConnectionsRowMutationV1Schema } = await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
        const providerConnectionId = 'pc_01J00000000000000000000000';
        const { SessionModelSelectionV1Schema } = await import('@happier-dev/protocol/providers/selection/v1');
        const { buildCustomProviderTemplate, createCustomProviderDraft } = await import('@/providers/authoring/state');
        const { ProviderConnectionV1Schema } = await import('@happier-dev/protocol/providers/connections/v1');
        const providerConnection = ownProvider ? ProviderConnectionV1Schema.parse({
            v: 1, id: providerConnectionId, source: { kind: 'custom', template: buildCustomProviderTemplate({
                ...createCustomProviderDraft('openai-chat'), name: 'Acme', baseUrl: 'https://acme.test/v1',
                requiresApiKey: false, catalog: 'manual',
            }) }, role: 'named', displayName: 'Acme', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
        }) : null;
        let providerCatalog = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: providerConnection ? [providerConnection] : [],
            accountGrants: allMachines ? [{ v: 1 as const, connectionId: providerConnectionId,
                connectionSecurityFingerprint: 'account-security', confirmedAt: 1 }] : [],
        };
        let providerRevision = 1;
        const providerEffects: string[] = [];
        const personalModel = ownProvider ? SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 123, ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId, modelId: 'gateway/only',
        } }) : undefined;
        writeNewSessionDraftToRepository({ scope, draftId,
            draft: { ...seeded, organizationPlacement: { folderId: null, tagIds: ['ordinary-managed-label'] },
                ...(personalModel ? { agentType: 'codex', modelSelection: personalModel,
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } : {}),
                ...(intent === 'home-handed-back' ? { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } } : {}) } });
        const organization = SessionOrganizationSnapshotResponseSchema.parse({ snapshot: {
            schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], orderEntries: [], labels: [], tagAssignments: [],
            tags: [{ tagId: 'managed-space-tag', tagKey: 'managed-space-tag', sortKey: null,
                display: { t: 'plain', v: { kind: 'space_membership', ...spaceMembership } }, archivedAt: null, createdAt: 1, updatedAt: 1 },
            { tagId: 'ordinary-managed-label', tagKey: 'ordinary-managed-label', sortKey: null,
                display: { t: 'plain', v: { label: 'Ordinary label' } }, archivedAt: null, createdAt: 1, updatedAt: 1 }],
        } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const joined = createDeferred<void>();
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => scope.accountId, encryptionMode: secret ? 'e2ee' : 'plain' });
        const instructionWrites: RequestInit[] = [];
        const instructions = { title: 'Guest instructions', markdown: 'Record which checks ran.' };
        if (withInstructions) artifactHttpBoundary = (url, init) => {
            const { origin, pathname, search } = new URL(url);
            if (origin !== new URL(homeA.serverUrl).origin) return null;
            if (pathname === '/v1/artifacts' && init?.method === 'POST') {
                instructionWrites.push(init);
                if (intent === 'instructions-failure') return Promise.resolve(Response.json({ error: 'forbidden' }, { status: 403 }));
            }
            return artifacts.handle(`${pathname}${search}`, init);
        };
        const acquisitions: Array<{ input: unknown; requestId: string | undefined; instructionWriteCount: number }> = [];
        const losesPrewarmResponse = intent === 'prewarm-response-lost';
        const prewarms = intent === 'prewarm-send' || losesPrewarmResponse;
        let acquireRequestId: string | undefined;
        let unavailableHome = providerRetryBeforeHome;
        const refusesManagedStart = intent === 'start-refused-project-open';
        const operationId = 'FIX30-acquire';
        const recoveryRequestIds: string[] = [];
        const controller = { machineId: 'machine-b', installationId: 'test-installation' };
        const controllerCustodian = appStartsAfterEnrollment
            ? { accountId: 'controller-owner', displayName: 'Controller Owner' }
            : { accountId: scope.accountId, displayName: 'Account A' };
        const acquireHttp = await createExternalActionAccountHttpBoundary({
            serverUrl: homeA.serverUrl, serverIdentityId: homeA.serverIdentityId!, accountId: 'account-a',
            ...controller, actionId: 'machines.managed.acquire', tokenEpoch: 1,
            ...(encryption ? { encryption, managedAcquireDelegation: true, custodian: controllerCustodian } : {}),
            requesterInvocation: 'optional',
            execute: (input, context) => {
                acquireRequestId = context.requestId;
                acquisitions.push({ input, requestId: acquireRequestId, instructionWriteCount: instructionWrites.length });
                return { managedId: 'FIX30-paid', ...(refusesManagedStart ? { operation: { operationId } } : {}) };
            },
        });
        const preset = { id: 'guest-preset', homeId: homeA.serverIdentityId!, revision: 1 };
        const launch = { provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, name: 'FIX30 guest', choices: {} };
        const { createPlainManagedMachinePresetFixture, createManagedPresetRecipientCensusFixture, sealManagedPresetForFixtureAccount } =
            await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const { ManagedMachinePresetV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetV1');
        const plainPreset = presetStart ? createPlainManagedMachinePresetFixture({
            ...preset, name: launch.name, launch, controller,
            owner: appStartsAfterEnrollment ? { kind: 'team', teamId: 'guest-team' } : { kind: 'account', accountId: scope.accountId },
            ...(appStartsAfterEnrollment ? { teamAcquireDelegated: true } : {}),
        }) : null;
        const recipient = encryptedPreset && encryption && sealingCurrentness ? createManagedPresetRecipientCensusFixture({
            accountId: scope.accountId, contentPublicKey: encryption.contentDataKey, currentness: sealingCurrentness,
        }) : null;
        const sealPreset = async (revision: number, name: string) => {
            if (!encryption || !recipient) throw new Error('Expected the Home preset owner\'s recovery key');
            const sealed = await sealManagedPresetForFixtureAccount({
                homeId: preset.homeId, accountId: scope.accountId, encryption, provesAccount: true, preset: {
                    presetId: preset.id, content: {
                        v: 1, name,
                        ...(personalEncryptedPreset ? { launch: { ...launch, name } }
                            : { funding: { kind: 'home', size: intent === 'home-preset-resized' && revision === 2 ? 'standard' : 'small' } }),
                        ...(intent === 'home-preset-setup-changed' && revision === 2
                            ? { setup: { scripts: [{ body: 'echo new setup', affects: 'none' }] } } : {}),
                    },
                    recipientCensus: [recipient],
                    randomBytes: length => new Uint8Array(length).fill(revision + 33),
                },
            });
            return ManagedMachinePresetV1Schema.parse({ ...preset, revision, owner: { kind: 'account', accountId: scope.accountId },
                ...(personalEncryptedPreset ? { controller } : { workflowRunEndEffect: 'delete' }), contentEncryptionMode: 'e2ee', ...sealed });
        };
        let savedPreset = encryptedPreset ? await sealPreset(1, launch.name) : plainPreset;
        const chosenName = 'My controller machine';
        const presetClient = createMachinePresetCollectionClient(scope, preset.homeId);
        const readSavedPreset = async () => {
            const result = await presetClient.read('machines.presets.get', { homeId: preset.homeId, id: preset.id });
            if (result.kind !== 'succeeded' || result.value.kind !== 'found') throw new Error('Expected the opened saved preset');
            return result.value.preset;
        };
        const releasePresetRead = createDeferred<void>();
        const pendingPresetRead = createDeferred<void>();
        let holdingPriorPreset = false;
        const presetReads: number[] = [];
        const presetResolutions: number[] = [];
        const controllerAccess = {
            installationMlDsa65PublicKey: acquireHttp.machine.installationMlDsa65PublicKey!,
            custodian: { accountId: controllerCustodian.accountId },
        };
        const selection = createManagedMachineSelectionDraft({
            ...(savedPreset ? {
                presetOrigin: { ...preset, controller, ...(appStartsAfterEnrollment ? { teamAcquireDelegated: true } : {}) },
                presetContentOverride: { content: savedPreset.content },
            } : {}),
            enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation: 'none' },
            selection: presetStart ? { kind: 'preset', ...preset } : { kind: 'one-off', homeId: homeA.serverIdentityId!, controller,
                launch, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
            receipt: { controller, launch,
                optionStatus: 'current', prerequisites: [], billing: { location: 'cloud', stoppedBilling: 'billed' },
                retentionCapabilities: { supportedIntents: ['delete'] }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
            archiveEffect: 'keep',
        });
        const guest = createMachineFixture({ id: 'FIX30-guest', activeAt: Date.now(),
            ...(ownProvider ? { accessClass: 'restricted' as const } : {}), metadata: {
            ...createMachineFixture().metadata!, homeDir: '/guest', host: 'FIX30-guest',
        } });
        const spawned: unknown[] = [];
        const spawnRequestIds: Array<string | undefined> = [];
        const spawnHttp = await createExternalActionAccountHttpBoundary({
            serverUrl: homeA.serverUrl, serverIdentityId: homeA.serverIdentityId!, accountId: 'account-a',
            machineId: guest.id, machine: guest, installationId: 'FIX30-guest-installation', actionId: 'session.spawn_new', tokenEpoch: 1,
            ...(ownProvider ? { accessClass: 'restricted' as const } : {}),
            ...(encryption ? { encryption } : {}),
            requesterInvocation: 'optional',
            execute: (input, context) => {
                spawned.push(input);
                spawnRequestIds.push(context.requestId);
                if (ownProvider) {
                    providerEffects.push('start');
                    if (providerOffAfterWrite && spawned.length === 1) {
                        providerCatalog = { ...providerCatalog, machineGrants: [] };
                        providerRevision += 1;
                        return { type: 'error', code: 'target_unavailable', retryable: false };
                    }
                }
                if (!refusesManagedStart && intent.startsWith('start-refused') && spawned.length <= 2) {
                    return { type: 'error', code: 'target_unavailable', retryable: false };
                }
                return { type: 'success', disposition: 'created', sessionId: 'FIX30-session',
                    executionTarget: { serverId: homeA.serverIdentityId, machineId: guest.id },
                    organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'accepted', localId: 'FIX30-input' } };
            },
        });
        const guestRow = spawnHttp.machine;
        if (encryption) {
            const { MachineEncryption } = await import('@/sync/encryption/machineEncryption');
            const { EncryptionCache } = await import('@/sync/encryption/encryptionCache');
            socketBoundary.machineRpcCipher = new MachineEncryption(guest.id, await encryption.openEncryption(null), new EncryptionCache());
        }
        // The Home made this one, and the computer handed its Start back: this app sends it.
        const handedBack = intent === 'home-handed-back';
        let managed = ManagedMachineReadSnapshotV1Schema.parse({ id: 'FIX30-paid', homeId: homeA.serverIdentityId, controller,
            ...(handedBack ? { homeCreation: { errorCode: 'target_unavailable' } } : {}),
            custodianAccountId: controllerCustodian.accountId,
            ...(appStartsAfterEnrollment ? { enrollmentAccountId: scope.accountId, controllerAccess } : {}),
            launch: selection.receipt.launch, allocation: 'bound',
            resource: { contributionRef: selection.receipt.launch.provider, schemaVersion: 1, value: {} },
            creationState: 'active', enrolledMachineId: guest.id, desired: 'start', desiredWhen: 'now', intentRevision: 1,
            observation: { observedAt: Date.now(), availability: 'present', power: 'running', storage: 'retained' },
            retention: selection.receipt.retention, wakeOnAcceptedMessage: false });
        const { MANAGED_AGENT_START_PHASE_V1 } = await import('@happier-dev/protocol/machines/managed/actionIdsV1');
        const operationHttp = refusesManagedStart ? await createExternalActionAccountHttpBoundary({
            serverUrl: homeA.serverUrl, serverIdentityId: homeA.serverIdentityId!, accountId: scope.accountId,
            ...controller, actionId: 'action.operations.get', tokenEpoch: 1, requesterInvocation: 'optional',
            execute: async () => {
                await joined.promise;
                return { kind: 'found', operation: {
                    version: 1, operationId, revision: 2, actionId: 'machines.managed.acquire', requestId: acquireRequestId,
                    state: 'failed', scope: { accountId: scope.accountId, machineId: controller.machineId },
                    title: 'Create managed machine', createdAt: 1, startedAt: 1, settledAt: 2, cancellation: 'unsupported',
                    domainRef: { kind: 'managedMachine', id: managed.id, controller, resource: managed.resource },
                    progress: { kind: 'phase', phase: MANAGED_AGENT_START_PHASE_V1, label: 'Starting Session' },
                    error: { errorCode: 'workspace_sync_child_unavailable', error: 'workspace_sync_child_unavailable', effectAttempted: false,
                        failureCause: { phase: 'workspace_sync.endpoint_machine.read', errorClass: 'Error',
                            errorCode: 'workspace_sync_child_unavailable', httpStatus: null } },
                } };
            },
        }) : null;
        sessionHttpBoundary = async (url, init) => {
            const path = new URL(url).pathname;
            if (ownProvider && path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
                if (init?.method !== 'POST') return Response.json({ status: 'present', revision: providerRevision,
                    content: { t: 'plain', v: providerCatalog } });
                providerEffects.push('write');
                if (providerRetryWrite && providerEffects.length === 1) return new Response(null, { status: 403 });
                const mutation = ProviderConnectionsRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                if (mutation.content?.t !== 'plain') throw new Error('Expected a plain catalog write');
                expect(mutation.content.v.machineGrants).toMatchObject([{ connectionId: providerConnectionId, machineId: guest.id }]);
                providerCatalog = mutation.content.v;
                providerRevision += 1;
                return Response.json({ status: 'updated', revision: providerRevision, cursor: providerRevision });
            }
            const accountResponse = await fixtureHttp(url, init);
            if (accountResponse) return accountResponse;
            if (path === '/v1/machines/presets/get' && savedPreset) {
                const reading = savedPreset;
                presetReads.push(reading.revision);
                if (supersededRead ? holdingPriorPreset && reading.revision === 1 : reopenedBeforeRead && reading.revision === 2) {
                    pendingPresetRead.resolve();
                    await releasePresetRead.promise;
                    if (intent === 'preset-read-deleted') return Response.json({ kind: 'refused', code: 'preset_not_found' });
                    if (intent === 'preset-read-failed' || intent === 'preset-read-pending-failed') return new Response(null, { status: 503 });
                }
                return Response.json({ kind: 'found', preset: reading });
            }
            if (homePreset && path === '/v1/machines/presets/list') return Response.json({ kind: 'listed', presets: [savedPreset] });
            if (homePreset && path === '/v1/machines/managed/cloud-computers') return Response.json({
                sizes: ['small', 'standard'], encryptedStartReady: true,
                sources: [{ includedMillicredits: 30_000, availableMillicredits: 30_000 }],
            });
            if (homePreset && path === '/v1/machines/presets/recipient-census') {
                return Response.json({ kind: 'ready', contentEncryptionMode: 'e2ee', recipients: [recipient] });
            }
            if (homePreset && path === '/v1/machines/managed/controller/admit' && savedPreset) {
                const { input, requestId } = JSON.parse(String(init?.body));
                acquisitions.push({ input, requestId, instructionWriteCount: 0 });
                return Response.json({ machine: { id: managed.id, homeId: preset.homeId, custodianAccountId: scope.accountId,
                    allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
                    homeCreation: {}, retention: selection.receipt.retention, wakeOnAcceptedMessage: false,
                    preset: { id: savedPreset.id, revision: savedPreset.revision, contentEncryptionMode: 'e2ee' } },
                    presetContent: { content: savedPreset.content, recipients: savedPreset.recipients }, replayed: false });
            }
            if (path === '/v1/machines/presets/resolve-acquire' && savedPreset) {
                if (presetRetryAfterEnded) {
                    const { revision } = JSON.parse(String(init?.body));
                    presetResolutions.push(revision);
                    if (revision !== savedPreset.revision) return Response.json({ kind: 'refused', code: 'request_conflict' });
                }
                return Response.json({ kind: 'resolved', controller, controllerAccess });
            }
            if (path === '/v2/session-organization') return Response.json(organization);
            if (path === '/v2/sessions/lookup-by-tags') return Response.json({ sessions: [] });
            if (path.startsWith('/v1/actions/machines.managed.acquire')) {
                if (unavailableHome && path === '/v1/actions/machines.managed.acquire') return new Response(null, { status: 503 });
                const response = await acquireHttp.handle(new URL(url), init);
                if ((losesPrewarmResponse || replays) && path === '/v1/actions/machines.managed.acquire' && acquisitions.length === 1) {
                    return new Response(null, { status: 502 });
                }
                return response;
            }
            if (path.startsWith('/v1/actions/session.spawn_new')) {
                return await spawnHttp.handle(new URL(url), init);
            }
            if (operationHttp && path.startsWith('/v1/actions/action.operations.get')) {
                return await operationHttp.handle(new URL(url), init);
            }
            if (path === managedMachineActionEndpointPathV1('machines.managed.get')) {
                const target = JSON.parse(String(init?.body));
                if (typeof target.creationRequestId === 'string') {
                    if (cancelsBeforeAcquisition) return Response.json({ code: 'managed_not_found' }, { status: 404 });
                    if (ownProvider && !acquireRequestId) return Response.json({ code: 'managed_not_found' }, { status: 404 });
                    recoveryRequestIds.push(target.creationRequestId);
                    expect(target.creationRequestId).toBe(acquireRequestId);
                    if (replays) return Response.json({ ...managed, homeCreation: { pending: true } });
                }
                if (presetRetryAfterEnded && acquisitions.length === 1) {
                    return Response.json(ManagedMachineReadSnapshotV1Schema.parse({
                        id: managed.id, homeId: managed.homeId, controller, custodianAccountId: managed.custodianAccountId,
                        launch: managed.launch, allocation: 'confirmed-absent', creationState: 'canceled',
                        desired: 'start', desiredWhen: 'now', intentRevision: managed.intentRevision + 1,
                        retention: managed.retention, wakeOnAcceptedMessage: false,
                    }));
                }
                await joined.promise;
                return Response.json(ownProvider ? { ...managed, creationRequestId: acquireRequestId } : managed);
            }
            if (path === managedMachineActionEndpointPathV1('machines.managed.list')) {
                return Response.json(ManagedMachineActionOutputSchemasV1['machines.managed.list'].parse({ machines: [managed] }));
            }
            if (path === '/v1/machines') return Response.json((machineHttpSnapshots.get(new URL(url).origin) ?? [])
                .map(machine => machine.id === controller.machineId ? acquireHttp.machine
                    : machine.id === guest.id ? guestRow : createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine })));
            if (path === `/v1/machines/${guest.id}`) return Response.json({ machine: guestRow });
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, id => {
                    if (id === controller.machineId) return acquireHttp.machine;
                    const machine = machineHttpSnapshots.get(new URL(url).origin)?.find(row => row.id === id);
                    if (machine?.id === guest.id) return guestRow;
                    return machine ? createPlainMachineRowFixture({ id, accountId: 'account-a', machine }) : null;
                });
            }
            if (path === `/v1/machines/${guest.id}/access`) {
                const custodian = { accountId: 'account-a', displayName: 'Account A' };
                return Response.json({ machineId: guest.id, custodian, canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
                    access: { custodian, role: 'manage', resourceMode: encryption ? 'e2ee' : 'plain', accessState: 'ready' } });
            }
            return coreHttp(path) ?? createEmptyAccountBootstrapHttpResponse(path, init);
        };
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applySettingsLocal({ useEnhancedSessionWizard: false });
        routeBoundary.params = { spawnServerId: homeAScopeId, ...(handedBack ? {} : { directory: '/workspace/project' }) };
        let hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId,
            mountWorkflowComposer: workflowPreset });
        const refusesStart = intent.startsWith('start-refused');
        try {
            await act(async () => {
                const origin = new URL(homeA.serverUrl).origin;
                // This person has no computer of their own, so none has described its folders or Agents yet.
                const machines = handedBack ? [] : (machineHttpSnapshots.get(origin) ?? []).map(machine => ({
                    ...machine, installationId: controller.installationId, ...(appStartsAfterEnrollment ? { isShared: true } : {}),
                }));
                machineHttpSnapshots.set(origin, machines);
                storage.getState().applyMachines(machines, true, { sourceServerId: homeAScopeId });
            });
            const { getConnectedAccountCatalogValue } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
            await vi.waitFor(() => expect(getConnectedAccountCatalogValue({ serverId: homeAScopeId, accountId: 'account-a' }, 'purposes')).toMatchObject({ status: 'ready', stale: false }));
            await flushHookEffects();
            const model = hook.getCurrent();
            if (model.variant !== 'simple') throw new Error('Expected the real simple composer');
            const renderPicker = model.simpleProps.machinePopover?.renderContent;
            if (typeof renderPicker !== 'function') throw new Error('Expected the production Machine picker');
            const { NewSessionMachineSelectionContent } = await import('../components/NewSessionMachineSelectionContent');
            const pickerScreen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
                {renderPicker({ requestClose() {}, maxHeight: 420 })}
            </InjectedAuthProvider>);
            try {
                const picker = () => pickerScreen.root.findByType(NewSessionMachineSelectionContent);
                // The receipt starts the session only while the composer holds a drafted prompt (58d receipt, Q2).
                expect(picker().props.managedMachineStartsSession?.()).toBe(false);
                await act(async () => {
                    model.simpleProps.setSessionPrompt('FIX30 drafted work');
                    if (withInstructions) {
                        const editor = hook.getCurrent().instructionsCreation;
                        if (!editor) throw new Error('Expected the Instructions editor in New Session');
                        editor.onDraftChange(instructions);
                    }
                });
                expect(instructionWrites).toHaveLength(0);
                expect(picker().props.managedMachineStartsSession?.()).toBe(true);
                socketBoundary.emits.mockClear();
                socketBoundary.fetches.mockClear();
                if (homePreset) {
                    const row = `${picker().props.testIdPrefix}-managed-machine:${preset.homeId}:preset:${preset.id}:1`;
                    await vi.waitFor(() => expect(pickerScreen.findByTestId(row)).not.toBeNull());
                    await act(async () => pickerScreen.pressByTestId(row));
                    await vi.waitFor(() => expect(hook.getCurrent().managedMachineDraft?.selection).toMatchObject({
                        selection: { id: preset.id, revision: 1 }, presetOrigin: { homeCreates: true, homeFunding: { size: 'small' } },
                    }));
                } else if (personalEncryptedPreset) {
                    const opened = await readSavedPreset();
                    const prepared = await presetClient.prepareAcquireOverride(opened, { launchName: chosenName });
                    if (prepared.kind !== 'ready') throw new Error(`Saving the chosen launch name failed: ${prepared.code}`);
                    const draft = createManagedMachineSelectionDraft({
                        deferredAuthorPreset: true,
                        selection: { kind: 'preset', ...preset },
                        presetContentOverride: prepared.override,
                        presetOrigin: { ...managedMachinePresetOrigin(opened), name: chosenName },
                    });
                    await act(async () => picker().props.onSelectManagedMachine?.(draft));
                    expect(hook.getCurrent().managedMachineDraft?.selection?.selection).toEqual({ kind: 'preset', ...preset });
                } else await act(async () => {
                    if (intent === 'route-send') {
                        const { setNewSessionPickerReturnParams } = await import('../navigation/setNewSessionPickerReturnParams');
                        setNewSessionPickerReturnParams({
                            navigation: { getState: () => ({ index: 1, routes: [
                                { key: 'composer', name: '(app)/new/index' }, { key: 'picker', name: '(app)/new/pick/machine' },
                            ] }), dispatch: event => { routeBoundary.params = { ...routeBoundary.params, ...event.payload.params }; } },
                            router: { replace: routeBoundary.replace }, currentParams: routeBoundary.params,
                            routeParams: { machineId: undefined, spawnServerId: homeAScopeId },
                            managedMachineSelection: selection, managedMachineUseOptions: { send: true },
                        });
                    } else {
                        picker().props.onSelectManagedMachine?.(selection, prewarms ? { prewarmAccountId: 'account-a' }
                            : intent === 'send' || intent === 'cancel-start' || refusesStart || encryptedProjectPreset ? { send: true } : undefined);
                        if (intent === 'cancel') hook.getCurrent().managedMachineDraft?.cancel?.();
                    }
                });
            } finally { await pickerScreen.unmount(); }
            if (intent === 'route-send') await hook.rerender();
            await flushHookEffects();
            if (cancelsBeforeAcquisition) {
                await act(async () => {
                    const sending = readProductionCreateAction(hook.getCurrent())();
                    hook.getCurrent().managedMachineDraft?.cancel?.();
                    await sending;
                });
                expect(acquisitions).toEqual([]);
                expect(spawned).toEqual([]);
                expect(instructionWrites).toHaveLength(0);
                expect(readNewSessionDraftFromRepository({ scope, draftId })?.instructionsDraft).toEqual(instructions);
                return;
            }
            if (intent === 'manual-send') {
                const { describeSessionIsolationOutcome } = await import('../placement/sessionIsolationOutcome');
                const composer = hook.getCurrent();
                if (composer.variant !== 'simple' || !composer.sessionIsolation) {
                    throw new Error('Expected the real simple composer and its placement outcome');
                }
                expect(composer.simpleProps.machineName).toBe('FIX30 guest');
                expect(acquisitions).toHaveLength(0);
                expect(describeSessionIsolationOutcome({
                    ...composer.sessionIsolation, outcome: composer.sessionIsolation.proposedOutcome,
                    approval: composer.simpleProps.launchApproval,
                })).toEqual({ speaks: false });
            }
            const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
            const publishPresetChange = () => act(async () => { publishHomeAccountChange(homeAScopeId, undefined, { source: 'socket' }); });
            const updatePreset = async (changedLaunch = launch) => {
                await vi.waitFor(() => {
                    const current = hook.getCurrent();
                    expect(current.variant === 'simple' && current.simpleProps.machineName).toBe(launch.name);
                });
                if (intent === 'preset-renamed-reopened' || reopenedBeforeRead) await hook.unmount();
                const updated = encryptedPreset ? await sealPreset(2, 'Renamed guest') : createPlainManagedMachinePresetFixture({
                    ...preset, revision: 2, name: 'Renamed guest', launch: changedLaunch, controller, owner: { kind: 'account', accountId: scope.accountId },
                });
                if (supersededRead) holdingPriorPreset = true;
                else savedPreset = updated;
                if (intent === 'preset-renamed-reopened' || reopenedBeforeRead) {
                    hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId });
                } else {
                    await publishPresetChange();
                }
                if (reopenedBeforeRead) {
                    await pendingPresetRead.promise;
                    return () => { savedPreset = updated; return publishPresetChange(); };
                }
                await vi.waitFor(() => {
                    const current = hook.getCurrent();
                    expect(current.variant === 'simple' && current.simpleProps.machineName).toBe('Renamed guest');
                });
            };
            const changedLaunch = { ...launch, choices: { size: 'larger' } };
            const needsReview = presetEdited || intent === 'preset-read-pending-changed' || intent === 'preset-read-superseded-changed';
            const refusedRead = intent === 'preset-read-failed' || intent === 'preset-read-deleted';
            if (personalEncryptedPreset) {
                savedPreset = await sealPreset(2, 'Renamed guest');
                await publishPresetChange();
                await vi.waitFor(() => expect(presetReads).toContain(2));
            }
            const wake = !personalEncryptedPreset && !presetRetryAfterEnded
                && (presetRenamed || needsReview || homePreset || reopenedBeforeRead)
                ? await updatePreset(needsReview ? changedLaunch : launch) : undefined;
            const checkFreshStartAfterEnded = async (press: () => Promise<unknown>, idle: () => void) => {
                await press();
                await vi.waitFor(() => expect(acquisitions).toHaveLength(1));
                expect(acquisitions[0]?.input).toHaveProperty('selection.revision', 1);
                await vi.waitFor(idle);
                expect(readNewSessionDraftFromRepository({ scope, draftId })?.managedMachineAcquisition)
                    .toMatchObject({ requestId: acquisitions[0]?.requestId });
                await updatePreset();
                await press();
                await vi.waitFor(() => expect(presetResolutions).toHaveLength(2));
                expect(presetResolutions).toEqual([1, 2]);
                await vi.waitFor(() => expect(acquisitions.map(({ input }) => input)).toEqual([
                    expect.objectContaining({ selection: expect.objectContaining({ revision: 1 }) }),
                    expect.objectContaining({ selection: expect.objectContaining({ revision: 2 }) }),
                ]));
                expect(acquisitions[1]?.requestId).not.toBe(acquisitions[0]?.requestId);
            };
            if (sessionRetryAfterEnded) {
                await checkFreshStartAfterEnded(
                    () => act(async () => { void readProductionCreateAction(hook.getCurrent())(); }),
                    () => {
                        const current = hook.getCurrent();
                        expect(current.variant === 'simple' && current.simpleProps.isCreating === false).toBe(true);
                    },
                );
                return;
            }
            if (workflowPreset) {
                const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
                const Context = await createMountedCurrentUiContextWrapper();
                const pickerNode = hook.getCurrent().workflow?.chip.collapsedContentPopover?.renderContent({ requestClose: () => {}, maxHeight: 420 });
                if (!React.isValidElement(pickerNode)) throw new Error('Workflow picker is missing');
                const picker = await renderScreen(pickerNode, { wrapper: Context });
                try { await picker.pressByTestIdAsync('workflow-choice:builtin:plan-with-a-panel'); }
                finally { await picker.unmount(); }
                function Run() { return React.useSyncExternalStore(hook.subscribe, hook.getCurrent).workflow?.composer ?? null; }
                const run = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}><Context><Run /></Context></InjectedAuthProvider>);
                try {
                    await vi.waitFor(() => expect(run.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
                    const press = () => run.pressByTestIdAsync('workflow-run-inputs-run');
                    if (workflowRetryAfterEnded) {
                        await checkFreshStartAfterEnded(press,
                            () => expect(run.findByTestId('workflow-run-inputs-run')?.props.disabled).toBe(false));
                    } else {
                        await press();
                        await vi.waitFor(() => expect(acquisitions).toHaveLength(1));
                        expect(acquisitions[0]?.input).toHaveProperty('selection.revision', 2);
                    }
                } finally { await run.unmount(); }
                return;
            }
            if (needsReview) modalBoundary.show.mockClear();
            if (refusedRead) await act(async () => { releasePresetRead.resolve(); await flushHookEffects(); });
            if (intent === 'manual-send' || handedBack || withInstructions || presetRenamed || needsReview || homePreset || reopenedBeforeRead || ownProvider) {
                await act(async () => { void readProductionCreateAction(hook.getCurrent())(); });
            }
            if (reopenedBeforeRead && !refusedRead) {
                try {
                    const current = hook.getCurrent();
                    expect(current.variant === 'simple' && current.simpleProps.isCreating).toBe(true);
                    expect(acquisitions).toEqual([]);
                    if (intent === 'preset-read-cancelled') {
                        const { NewSessionManagedRunSlot } = await import('../components/NewSessionManagedRunSlot');
                        function Status() {
                            const model = React.useSyncExternalStore(hook.subscribe, hook.getCurrent);
                            return <NewSessionManagedRunSlot presentation={model.variant === 'simple' ? model.simpleProps.managedRun : null} />;
                        }
                        const status = await renderScreen(<Status />);
                        try { await status.pressByTestIdAsync('pendingMessages.managedRun.cancel'); }
                        finally { await status.unmount(); }
                        const cancelled = hook.getCurrent();
                        expect(cancelled.variant === 'simple' && cancelled.simpleProps.isCreating).toBe(false);
                    }
                    if (wake && supersededRead) {
                        await wake();
                        if (intent === 'preset-read-superseded') await vi.waitFor(() => {
                            expect(acquisitions.map(acquisition => acquisition.input)).toEqual([
                                expect.objectContaining({ selection: expect.objectContaining({ revision: 2 }) }),
                            ]);
                        });
                        if (intent === 'preset-read-superseded-changed') await vi.waitFor(() => {
                            expect(modalBoundary.show).toHaveBeenCalledWith(expect.objectContaining({
                                props: expect.objectContaining({ preset: expect.objectContaining({ revision: 2, launch: changedLaunch }) }),
                            }));
                        });
                    }
                } finally { await act(async () => { releasePresetRead.resolve(); }); }
                if (intent === 'preset-read-cancelled') {
                    await flushHookEffects();
                    expect(acquisitions).toEqual([]);
                    return;
                }
            }
            if (refusedRead || intent === 'preset-read-pending-failed') {
                const deleted = intent === 'preset-read-deleted';
                await vi.waitFor(() => expect(modalBoundary.alert).toHaveBeenCalledWith(
                    expect.any(String), deleted ? 'machinePresets.accessLost' : 'machinePresets.loadFailed',
                    expect.arrayContaining([expect.objectContaining({ text: deleted ? 'managedMachines.creation.changeMachine' : 'common.retry' })]),
                ));
                expect(acquisitions).toEqual([]);
                expect(presetReads.filter(revision => revision === 2)).toHaveLength(1);
                return;
            }
            if (homePreset && intent !== 'home-preset-renamed') {
                await vi.waitFor(() => {
                    const current = hook.getCurrent();
                    expect(current.variant === 'simple' && current.simpleProps.composerPickerRequest).toMatchObject({ kind: 'machine' });
                });
                expect(acquisitions).toEqual([]);
                return;
            }
            if (needsReview) {
                await vi.waitFor(() => expect(modalBoundary.show).toHaveBeenCalledWith(expect.objectContaining({
                    props: expect.objectContaining({ preset: expect.objectContaining({ revision: 2, launch: changedLaunch }), startsSession: true }),
                })));
                expect(acquisitions).toEqual([]);
                return;
            }
            if (intent === 'instructions-failure') {
                await vi.waitFor(() => {
                    expect(acquisitions).toHaveLength(0);
                    expect(instructionWrites).toHaveLength(1);
                    expect(modalBoundary.alert).toHaveBeenCalledWith(
                        expect.any(String), expect.stringContaining('bots.create.documentFailed'), expect.anything(),
                    );
                });
                expect(spawned).toHaveLength(0);
                expect(readNewSessionDraftFromRepository({ scope, draftId })?.instructionsDraft).toEqual(instructions);
                return;
            }
            if (intent === 'use' || intent === 'cancel') {
                expect(acquisitions).toEqual([]);
                expect(spawned).toEqual([]);
                expect(model.simpleProps.promptStore.getPrompt()).toBe('FIX30 drafted work');
                expect(hook.getCurrent().managedMachineDraft?.selection).toEqual(selection);
                const selectedComposer = hook.getCurrent();
                if (selectedComposer.variant !== 'simple') throw new Error('Expected the real simple composer');
                if (intent === 'use') expect(selectedComposer.simpleProps.machineName).toBe('FIX30 guest');
                return;
            }
            if (providerRetryBeforeHome) {
                await vi.waitFor(() => expect(hook.getCurrent().managedMachineDraft?.progress).toMatchObject({ kind: 'failed' }));
                expect(acquisitions).toEqual([]);
                unavailableHome = false;
                await act(async () => { void readProductionCreateAction(hook.getCurrent())(); });
            }
            await vi.waitFor(() => {
                const current = hook.getCurrent();
                expect(acquisitions.length, JSON.stringify({
                    progress: current.managedMachineDraft?.progress,
                    composer: current.variant === 'simple' ? current.simpleProps.connectionStatus : null,
                    alerts: modalBoundary.alert.mock.calls, exceptions: observabilityBoundary.capture.mock.calls.map(([error]) => error instanceof Error ? error.stack : error),
                    requests: socketBoundary.fetches.mock.calls,
                })).toBe(1);
            });
            if (projectOrigin) {
                expect(acquisitions[0]?.input).toHaveProperty('agentStart.authoringOrigin', projectOrigin);
                expect(spawned).toEqual([]);
                return;
            }
            if (presetRenamed || reopenedBeforeRead || homePreset) {
                expect(acquisitions[0]?.input).toHaveProperty('selection.revision', 2);
                if (reopenedBeforeRead) expect(presetReads.filter(revision => revision === 2)).toHaveLength(1);
                if (homePreset) expect(acquisitions[0]?.input).toMatchObject({ homeFunding: { kind: 'home', size: 'small' } });
                if (personalEncryptedPreset) {
                    const { ManagedMachinePresetLaunchNameOverrideV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachinePresetContentV1');
                    expect(acquisitions[0]?.input).not.toHaveProperty('homeFunding');
                    const override = ManagedMachinePresetLaunchNameOverrideV1Schema.parse(
                        (acquisitions[0]?.input as { presetContentOverride?: unknown }).presetContentOverride);
                    const [stagedContent, savedContent] = await presetClient.readAcquireContents(await readSavedPreset(), override);
                    expect(stagedContent?.launch?.name).toBe(chosenName);
                    expect(savedContent?.launch?.name).toBe('Renamed guest');
                }
                return;
            }
            const instructionsStack = () => [{
                id: 'session.instructions', ref: { kind: 'doc', serverId: homeAScopeId, artifactId: artifacts.list()[0]?.id },
                enabled: true, required: true, placement: 'system_append',
            }];
            if (withInstructions && !appStartsAfterEnrollment) {
                expect(acquisitions[0]?.input).toHaveProperty('agentStart.promptStack', instructionsStack());
                expect(acquisitions[0]?.instructionWriteCount).toBe(1);
            }
            if (replays) {
                await vi.waitFor(() => expect(hook.getCurrent().managedMachineDraft?.progress).toMatchObject({ kind: 'failed', code: 'outcome_unknown' }));
                await updatePreset(changedLaunch);
                // Home already holds the first Start, so a newer unsaved edit must stay only in the form.
                const edited = { title: 'Newer instructions', markdown: 'Keep this edit for another Start.' };
                await act(async () => { hook.getCurrent().instructionsCreation?.onDraftChange(edited); });
                const readsBeforeRetry = presetReads.length;
                await act(async () => { void readProductionCreateAction(hook.getCurrent())(); });
                await vi.waitFor(() => expect(acquisitions).toHaveLength(2));
                expect(acquisitions[1]).toEqual(acquisitions[0]);
                expect(presetReads).toHaveLength(readsBeforeRetry);
                expect(acquisitions[0]?.requestId).toBeTruthy();
                expect(recoveryRequestIds).toEqual([acquisitions[0]?.requestId]);
                expect(instructionWrites).toHaveLength(1);
                expect(readNewSessionDraftFromRepository({ scope, draftId })?.instructionsDraft).toEqual(edited);
                return;
            }
            if (ownProvider) {
                await vi.waitFor(() => expect(acquisitions).toHaveLength(1));
                if (allMachines) {
                    expect(acquisitions[0]?.input).toHaveProperty('agentStart.modelSelection', personalModel);
                    expect(providerEffects).toEqual([]);
                    return;
                }
                expect(acquisitions[0]?.input).not.toHaveProperty('agentStart');
                await act(async () => {
                    machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, [guest]);
                    await sync.refreshMachinesThrottled({ staleMs: 0 });
                    joined.resolve();
                });
                if (providerRetryWrite || providerOffAfterWrite) {
                    await vi.waitFor(() => expect(providerEffects, JSON.stringify(hook.getCurrent().managedMachineDraft?.progress))
                        .toEqual(providerRetryWrite ? ['write'] : ['write', 'start']));
                    await vi.waitFor(() => {
                        if (providerRetryWrite) expect(hook.getCurrent().managedMachineDraft?.progress).toMatchObject({ kind: 'failed' });
                        else expect(readStartFailure(hook.getCurrent())).not.toBeNull();
                    });
                    if (providerRetryWrite) {
                        const pendingProvider = { connectionId: providerConnectionId, machineSwitchDecided: false };
                        expect(readNewSessionDraftFromRepository({ scope, draftId })?.managedMachineAcquisition)
                            .toMatchObject({ managedId: managed.id, firstSessionProvider: pendingProvider });
                        await hook.unmount();
                        const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
                        resetSessionDraftRepositoryForTests();
                        hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
                        await vi.waitFor(() => expect(hook.getCurrent().managedMachineDraft?.acquisition)
                            .toMatchObject({ managedId: managed.id, firstSessionProvider: pendingProvider }));
                    }
                    await act(async () => { void readProductionCreateAction(hook.getCurrent())(); });
                }
                await vi.waitFor(() => expect(providerEffects.filter(effect => effect === 'start'))
                    .toHaveLength(providerOffAfterWrite ? 2 : 1));
                expect(providerEffects).toEqual(providerRetryWrite ? ['write', 'write', 'start']
                    : providerOffAfterWrite ? ['write', 'start', 'start'] : ['write', 'start']);
                expect(acquisitions).toHaveLength(1);
                return;
            }
            if (appStartsAfterEnrollment) {
                expect(acquisitions[0]?.input).not.toHaveProperty('agentStart');
                expect(acquisitions[0]?.instructionWriteCount).toBe(1);
            } else if (prewarms) {
                expect(acquisitions[0]?.input).not.toHaveProperty('agentStart');
                expect(hook.getCurrent().managedMachineDraft?.acquisition ?? null).toBeNull();
                if (losesPrewarmResponse) await vi.waitFor(() => {
                    expect(hook.getCurrent().managedMachineDraft?.progress).toMatchObject({ kind: 'failed', code: 'outcome_unknown' });
                });
                await act(async () => { void readProductionCreateAction(hook.getCurrent())(); });
            } else {
                expect(acquisitions[0]?.input).toMatchObject({ agentStart: { initialInput: { text: 'FIX30 drafted work' },
                    organizationPlacement: { folderId: null, tagIds: ['ordinary-managed-label', 'managed-space-tag'] } } });
            }
            expect(hook.getCurrent().managedMachineDraft?.selection).toEqual(selection);
            expect(spawned).toEqual([]);
            expect(model.simpleProps.promptStore.getPrompt()).toBe('FIX30 drafted work');
            if (intent === 'cancel-start') {
                await act(async () => { hook.getCurrent().managedMachineDraft?.cancel?.(); joined.resolve(); });
                await flushHookEffects();
                expect(spawned).toEqual([]);
                expect(model.simpleProps.promptStore.getPrompt()).toBe('FIX30 drafted work');
                return;
            }
            const listGuest = () => act(async () => {
                machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, [guest]);
                await sync.refreshMachinesThrottled({ staleMs: 0 });
            });
            // A computer that was just made has no Agent yet; its Start installs it.
            if (handedBack) socketBoundary.uninstalledAgentId = 'opencode';
            await listGuest();
            await act(async () => { joined.resolve(); });
            if (refusesManagedStart) {
                await vi.waitFor(() => expect(hook.getCurrent().managedMachineDraft?.progress)
                    .toMatchObject({ kind: 'failed', code: 'workspace_sync_child_unavailable' }));
                expect(spawned).toHaveLength(0);
                expect(hook.getCurrent().managedMachineDraft?.retryCreation).toBe('send');
                await act(async () => { void readProductionCreateAction(hook.getCurrent())(); });
                await vi.waitFor(() => expect(spawned).toHaveLength(1));
                expect(spawnRequestIds[0]).toBeTruthy();
                expect(spawnRequestIds[0]).not.toBe(acquireRequestId);
                expect(spawned[0]).toMatchObject({ executionTarget: { machineId: guest.id },
                    managedCreation: { managedId: managed.id } });
                expect(acquisitions).toHaveLength(1);
                return;
            }
            await vi.waitFor(() => expect(spawned, JSON.stringify({
                progress: hook.getCurrent().managedMachineDraft?.progress,
                rpcMethods: socketBoundary.emits.mock.calls.map(([request]) => request.payload?.method),
                capabilityInvocations: socketBoundary.emits.mock.calls.filter(([request]) => request.payload?.method?.endsWith(':capabilities.invoke'))
                    .map(([request]) => request.payload.params),
                alerts: modalBoundary.alert.mock.calls, exceptions: observabilityBoundary.capture.mock.calls.map(([error]) => error instanceof Error ? error.stack : error),
                requests: socketBoundary.fetches.mock.calls,
            })).toHaveLength(1));
            expect(spawned[0]).toMatchObject({
                executionTarget: { serverId: homeA.serverIdentityId, machineId: guest.id }, initialInput: { text: 'FIX30 drafted work' },
                managedCreation: { homeId: homeA.serverIdentityId, managedId: managed.id },
                organizationPlacement: { sectionId: null, tagIds: appStartsAfterEnrollment
                    ? ['ordinary-managed-label'] : ['ordinary-managed-label', 'managed-space-tag'] },
            });
            await flushHookEffects();
            if (withInstructions) {
                expect(spawned[0]).toHaveProperty('promptStack', instructionsStack());
                expect(instructionWrites).toHaveLength(1);
            }
            if (refusesStart) {
                await vi.waitFor(() => expect(readStartFailure(hook.getCurrent())).not.toBeNull());
                if (intent !== 'start-refused') {
                    // Stopped or asleep through Happier, the Home knows it. Stopped at its Provider, it still believes that the
                    // computer runs, and only a start makes it look.
                    if (intent === 'start-refused-then-stopped') managed = { ...managed, desired: 'stop', observation: { ...managed.observation!, power: 'stopped' } };
                    if (intent === 'start-refused-then-sleeping') managed = { ...managed, desired: 'suspend', observation: { ...managed.observation!, power: 'suspended' } };
                    await hook.unmount();
                    guestRow.active = false;
                    guestRow.activeAt = 1;
                    hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId });
                    machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, [{ ...guest, active: false, activeAt: 1 }]);
                    await act(async () => { await sync.refreshMachinesThrottled({ staleMs: 0 }); });
                    // Its Agents can't be read, so the person agrees to the install once more.
                    modalBoundary.confirm.mockResolvedValueOnce(true);
                    await act(async () => { void readProductionCreateAction(hook.getCurrent())(); });
                    await vi.waitFor(() => expect(spawned).toHaveLength(2), { timeout: 5000 });
                    expect(spawned[1]).toMatchObject({ executionTarget: { machineId: guest.id } });
                    // The computer's own state is why it did not start, so that line leads.
                    await vi.waitFor(() => {
                        const model = hook.getCurrent();
                        expect((model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer).connectionStatus)
                            .toMatchObject({ recovery: 'machine' });
                    });
                    expect(modalBoundary.alert).not.toHaveBeenCalled();
                    expect(hook.getCurrent().managedMachineDraft?.progress).not.toMatchObject({ kind: 'ready' });
                    expect(acquisitions).toHaveLength(1);
                    return;
                }
                // Pressed again on the same page: the computer is already chosen and read.
                await act(async () => { void readProductionCreateAction(hook.getCurrent())(); });
                await vi.waitFor(() => expect(spawned).toHaveLength(2), { timeout: 5000 });
                await vi.waitFor(() => expect(readStartFailure(hook.getCurrent())).not.toBeNull());
                // The draft names its computer until a Session starts there or the person deletes it.
                expect(readNewSessionDraftFromRepository({ scope, draftId })?.managedMachineAcquisition).toMatchObject({ managedId: managed.id });
                await hook.unmount();
                const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
                resetSessionDraftRepositoryForTests();
                hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId });
                await listGuest();
                act(() => { void readProductionCreateAction(hook.getCurrent())(); });
                // At once, before anything is asked: the card no longer speaks of the last start.
                expect(hook.getCurrent().managedMachineDraft?.progress).toMatchObject({ kind: 'acquiring', managedId: managed.id });
                await vi.waitFor(() => expect(spawned).toHaveLength(3), { timeout: 5000 });
                expect(spawned[2]).toMatchObject({ executionTarget: { machineId: guest.id } });
                expect(acquisitions).toHaveLength(1);
                return;
            }
            expect(acquisitions).toHaveLength(1);
            if (losesPrewarmResponse) {
                expect(acquireRequestId).toBeTruthy();
                expect(recoveryRequestIds).toEqual([acquireRequestId]);
            }
            expect(spawned).toHaveLength(1);
        } finally { joined.resolve(); await hook.unmount(); }
    });

    it('keeps the mounted embedded composer quiet across unrelated Machine and Session arrivals', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const { createPromptLibraryCatalogBoundary } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
        const { getPromptLibraryCatalogValue } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
        const catalog = createPromptLibraryCatalogBoundary();
        sessionHttpBoundary = async (url, init) => {
            const path = new URL(url).pathname;
            if (path === '/v2/cursor' || path === '/v2/changes') return createEmptyAccountBootstrapHttpResponse(path, init);
            if (path === '/v2/teams/label-envelopes') return Response.json({ teams: [], usageNames: [] });
            return coreHttp(path) ?? await catalog.handle(path, init);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('composer-publication-locality', { applyConnectionManager: true }));
        const { storage } = await import('@/sync/domains/state/storage');
        const { createMachineFixture, createSessionFixture, flushHookEffects } = await import('@/dev/testkit');
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applySettingsLocal({ useEnhancedSessionWizard: false, newSessionDraftEntryMode: 'alwaysFresh' });
        const machineMetadata = createMachineFixture().metadata!;
        const selected = createMachineFixture({ id: 'composer-selected', activeAt: Date.now(),
            metadata: { ...machineMetadata, displayName: 'Selected', homeDir: '/selected' } });
        let others = Array.from({ length: 127 }, (_, index) => createMachineFixture({ id: `composer-other-${index}`,
            metadata: { ...machineMetadata, displayName: `Other ${index}` } }));
        const publishMachines = () => {
            machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, [selected, ...others]);
            storage.getState().applyMachines([selected, ...others], true, { sourceServerId: homeAScopeId });
        };
        publishMachines();
        const sessions = Array.from({ length: 1000 }, (_, index) => createSessionFixture({ id: `composer-session-${index}`,
            serverId: homeAScopeId, metadata: { machineId: others[0]!.id, path: `/other/${index}`, host: 'other' } }));
        storage.getState().applySessions(sessions);
        routeBoundary.params = { machineId: selected.id, directory: '/authored' };
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { NewSessionLaunchSurface } = await import('../components/NewSessionLaunchSurface');
        const { NewSessionComposerCard } = await import('../components/NewSessionComposerCard');
        const { SessionAuthoringComposer } = await import('@/components/sessions/authoring/SessionAuthoringComposer');
        const { NewSessionEmbeddedHostProvider } = await import('../navigation/newSessionHost');
        const { useNewSessionEmbeddedHostState } = await import('../navigation/useNewSessionEmbeddedHostState');
        const initialParams = { machineId: selected.id, directory: '/authored', spawnServerId: homeAScopeId };
        function EmbeddedComposerFixture() {
            const { host } = useNewSessionEmbeddedHostState(initialParams);
            return <NewSessionEmbeddedHostProvider host={host}><NewSessionScreen presentation="embedded" /></NewSessionEmbeddedHostProvider>;
        }
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <EmbeddedComposerFixture />
        </InjectedAuthProvider>);
        try {
            // Join the focus effect's existing refresh, so its selected-row
            // hydration is not confused with the unrelated-arrival window.
            await act(async () => {
                await sync.resumeSync('server-reachable');
                await sync.refreshMachinesThrottled({ staleMs: 15_000 });
            });
            await vi.waitFor(() => expect(getPromptLibraryCatalogValue({ serverId: homeAScopeId, accountId: 'account-a' },
                'role-overrides').status).toBe('ready'));
            await flushHookEffects();
            expect(storage.getState().machineListByServerId[homeAScopeId]?.find(machine => machine.id === selected.id))
                .toMatchObject({ metadata: { displayName: 'Selected', homeDir: '/selected' }, availability: { kind: 'available' } });
            expect(screen.root.findByType(NewSessionComposerCard).props.panelProps.machineName).toBe('Selected');
            const readOutputs = () => [screen.root.findByType(NewSessionLaunchSurface).props,
                screen.root.findByType(NewSessionComposerCard).props,
                screen.root.findByType(SessionAuthoringComposer).props];
            // These are the actual output boundaries of Inner, EmbeddedCard and
            // ComposerCard, respectively; each execution publishes fresh JSX props.
            let previous = readOutputs();
            const renders = [0, 0, 0];
            const stop = screen.subscribe(() => {
                const next = readOutputs();
                next.forEach((props, index) => { if (props !== previous[index]) renders[index]! += 1; });
                previous = next;
            });
            try {
                for (let index = 0; index < 5; index += 1) {
                    others = others.map((machine, position) => position === index ? { ...machine, metadataVersion: machine.metadataVersion + 1,
                        metadata: { ...machine.metadata!, displayName: `Changed other ${index}` } } : machine);
                    const incumbent = storage.getState().machineListByServerId[homeAScopeId]?.find(machine => machine.id === selected.id);
                    await act(async () => { storage.getState().applyMachines([others[index]!], false, { sourceServerId: homeAScopeId }); });
                    expect(storage.getState().machineListByServerId[homeAScopeId]?.find(machine => machine.id === selected.id)).toBe(incumbent);
                    await act(async () => { storage.getState().applySessions([{ ...sessions[index]!, metadataVersion: 2,
                        metadata: { ...sessions[index]!.metadata!, name: `Unrelated ${index}` } }]); });
                }
                expect(renders).toEqual([0, 0, 0]);
                const incumbent = storage.getState().machineListByServerId[homeAScopeId]?.find(machine => machine.id === selected.id);
                if (!incumbent) throw new Error('Missing selected Machine');
                await act(async () => { storage.getState().applyMachines([{ ...incumbent, metadataVersion: incumbent.metadataVersion + 1,
                    metadata: { ...incumbent.metadata!, displayName: 'Selected renamed' } }], false, { sourceServerId: homeAScopeId }); });
                expect(storage.getState().machineListByServerId[homeAScopeId]?.find(machine => machine.id === selected.id))
                    .toMatchObject({ metadata: { displayName: 'Selected renamed' }, availability: { kind: 'available' } });
                expect(renders.every(count => count > 0)).toBe(true);
                expect(screen.root.findByType(NewSessionComposerCard).props.panelProps.machineName).toBe('Selected renamed');
                expect(screen.root.findByType(NewSessionComposerCard).props.panelProps.selectedPath).toBe('/authored');
            } finally { stop(); }
        } finally { await screen.unmount(); }
    });

    it.each([false, true])('admits a fresh New Session without Account-wide draft readiness and retains its generated route identity (seeded=%s)', async (seeded) => {
        const heldList = createDeferred<void>();
        let listRequested = false;
        const readAddresses: unknown[] = [];
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: true } } } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = async (url, init) => {
            const path = new URL(url).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities,
                    serverIdentity: { serverIdentityId: profiles.getActiveServerSnapshot().serverId } } });
            if (path === '/v2/account/session-drafts/list') { listRequested = true; await heldList.promise; return Response.json({ items: [] }); }
            if (path === '/v2/account/session-drafts/read') {
                readAddresses.push(JSON.parse(String(init?.body)).address);
                return Response.json({ status: 'absent' });
            }
            return coreHttp(path);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`surface-ready-${seeded}`, { applyConnectionManager: true }));
        const { storeTempData, peekTempData } = await import('@/utils/sessions/tempDataStore');
        const dataId = seeded ? storeTempData({ prompt: 'seeded input' }) : undefined;
        routeBoundary.params = dataId ? { dataId } : {};
        const { storage } = await import('@/sync/domains/state/storage');
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applySettingsLocal({ newSessionDraftEntryMode: 'alwaysFresh', collectionSpacesEnabled: true, sessionSpacesEnabled: true });
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const draftScope = { serverId: homeAScopeId, accountId: 'account-a' };
        // Draft census is demand-driven; hold the real owner pending explicitly.
        const draftOwner = sync as unknown as {
            prepareSessionDraftRepositoryRuntime(): Promise<void>;
            refreshSessionDraftRepositoryForSync(): Promise<void>;
        };
        // A connection that is still starting retires the first Account read.
        await vi.waitFor(() => draftOwner.prepareSessionDraftRepositoryRuntime());
        const hydration = draftOwner.refreshSessionDraftRepositoryForSync();
        const element = () => React.createElement(InjectedAuthProvider, { credentials: { token: homeAToken },
            children: React.createElement(NewSessionScreen, { presentation: 'embedded' }) });
        const screen = await renderScreen(element());
        try {
            await vi.waitFor(() => expect(routeBoundary.params.draftId).toEqual(expect.any(String)));
            await vi.waitFor(() => expect(listRequested).toBe(true));
            expect(storage.getState().isSessionDraftsReady).toBe(false);
            expect(readAddresses).toEqual([]);
            const draftId = routeBoundary.params.draftId;
            // Opening the ordinary entry in a Space stores nothing until the person writes.
            if (!seeded) expect(getSessionDraftSnapshot(draftScope, { kind: 'newSession', draftId })).toBeNull();
            const composer = screen.root.findByType(AgentInput);
            expect(composerText(composer)).toBe(seeded ? 'seeded input' : '');
            if (dataId) expect(peekTempData(dataId)).toBeNull();
            await act(async () => { composer.props.onChangeText('newer local input'); });
            await screen.update(element());
            expect(routeBoundary.params.draftId).toBe(draftId);
            expect(screen.root.findByType(AgentInput)).toBe(composer);
            expect(composerText(screen.root.findByType(AgentInput))).toBe('newer local input');
            // Settle the same background repository owner that bootstrap uses;
            // unrelated core projection queues do not own this continuity check.
            await act(async () => { heldList.resolve(); await hydration; });
            expect(storage.getState().isSessionDraftsReady).toBe(true);
            expect(screen.root.findByType(AgentInput)).toBe(composer);
            expect(composerText(screen.root.findByType(AgentInput))).toBe('newer local input');
            // The default Space is every list's starting view, not a choice: the authored draft names no Space.
            await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope: draftScope, draftId })?.input).toBe('newer local input'));
            expect(readNewSessionDraftFromRepository({ scope: draftScope, draftId })?.spaceMembership ?? null).toBeNull();
        } finally { heldList.resolve(); await screen.unmount(); }
    });

    it('opens "New session here" in its Section as entry context: no stored draft until typing, then the draft keeps the Section', async () => {
        const draftId = '00000000-0000-4000-8000-000000000931';
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: true } } } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const draftWrites: unknown[] = [];
        sessionHttpBoundary = async (url, init) => {
            const path = new URL(url).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities,
                    serverIdentity: { serverIdentityId: profiles.getActiveServerSnapshot().serverId } } });
            if (path === '/v2/account/session-drafts/list') return Response.json({ items: [] });
            if (path === '/v2/account/session-drafts/read') return Response.json({ status: 'absent' });
            if (path.startsWith('/v2/account/session-drafts/')) draftWrites.push(path);
            return coreHttp(path);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('section-entry', { applyConnectionManager: true }));
        routeBoundary.params = { draftId, sectionId: 'section-here', spawnServerId: homeAScopeId };
        const { storage } = await import('@/sync/domains/state/storage');
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const draftScope = { serverId: homeAScopeId, accountId: 'account-a' };
        const element = () => React.createElement(InjectedAuthProvider, { credentials: { token: homeAToken },
            children: React.createElement(NewSessionScreen, { presentation: 'embedded' }) });
        const screen = await renderScreen(element());
        try {
            const composer = await vi.waitFor(() => screen.root.findByType(AgentInput));
            expect(getSessionDraftSnapshot(draftScope, { kind: 'newSession', draftId })).toBeNull();
            expect(draftWrites).toEqual([]);
            await act(async () => { composer.props.onChangeText('typed here'); });
            await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope: draftScope, draftId })?.organizationPlacement)
                .toEqual({ folderId: 'section-here', tagIds: [] }));
        } finally { await screen.unmount(); }
    });

    it.each(['one Home', 'two Homes'])('keeps the nested Project Section and Tags through Send and draft reopen with %s', async mode => {
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { buildNewSessionInFolderRouteParams } = await import('../navigation/newSessionRouteParams');
        const { buildNewSessionDraftContinueRoute } = await import('@/components/sessions/drafts/newSessionDraftNavigation');
        const { flushSessionDraftLocally, reloadSessionDraftFromLocalPersistence } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { fetchAndApplySessionOrganizationSnapshot } = await import('@/sync/ops/sessionOrganization');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: true }, folders: { enabled: true } } } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const draftId = crypto.randomUUID();
        const address = { kind: 'newSession' as const, draftId };
        const target = mode === 'two Homes' ? 'b' : 'a';
        const placement = { folderId: `folder-${target}`, tagIds: [`tag-${target}`] };
        sessionHttpBoundary = async (url, init) => {
            const { hostname, pathname } = new URL(url);
            const home = hostname === 'home-b.example.test' ? 'b' : 'a';
            const serverId = (home === 'b' ? homeB?.serverIdentityId : homeA?.serverIdentityId) ?? profiles.getActiveServerSnapshot().serverId;
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities, serverIdentity: { serverIdentityId: serverId } } });
            if (pathname === '/v1/account/profile') return Response.json({ ...profileDefaults, id: `account-${home}` });
            if (pathname === '/v2/account/session-drafts/list') return Response.json({ items: [] });
            if (pathname === '/v2/account/session-drafts/read') return Response.json({ status: 'absent' });
            if (pathname === '/v1/account/project-rows/list') {
                return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [{
                    id: `checkout-${home}`, serverId, machineId: 'machine-b', rootPath: '/workspace/project', createdAtMs: 1,
                }] }));
            }
            if (pathname === '/v2/session-organization') {
                const workspace = { t: 'workspaceRef', serverId, workspaceRefId: `checkout-${home}` };
                const folder = (folderId: string, parentFolderId: string | null, name: string) => ({
                    folderId, folderKey: folderId, parentFolderId, parentFolderKey: parentFolderId, sortKey: null, archivedAt: null,
                    display: { t: 'plain', v: { name, workspace } }, createdAt: 1, updatedAt: 1,
                });
                return Response.json({ snapshot: { schemaVersion: 1, version: 1, pins: [], folderAssignments: [], orderEntries: [],
                    labels: [], tagAssignments: [], folders: [
                        folder(`parent-${home}`, null, `Project ${home}`), folder(`folder-${home}`, `parent-${home}`, `Nested ${home}`),
                    ], tags: [{ tagId: `tag-${home}`, tagKey: `tag-${home}`, sortKey: null, archivedAt: null, createdAt: 1,
                        updatedAt: 1, display: { t: 'plain', v: { label: `Tag ${home}` } } }] } });
            }
            return coreHttp(pathname) ?? createEmptyAccountBootstrapHttpResponse(pathname, init);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`folder-entry-${target}`, { applyConnectionManager: true }));
        if (mode === 'two Homes') {
            await arrangeHomeB();
            await selectHomeView({ version: 1, activeTargetKind: 'group', activeTargetId: 'folder-entry-homes',
                groups: [{ id: 'folder-entry-homes', name: 'A and B', serverIds: [homeAScopeId, homeBScopeId] }] });
        }
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const targetServerId = target === 'b' ? homeBScopeId : homeAScopeId;
        const workspace = { t: 'workspaceScope' as const, serverId: targetServerId, machineId: 'machine-b', rootPath: '/workspace/project' };
        routeBoundary.params = buildNewSessionInFolderRouteParams({ draftId,
            folder: { serverId: targetServerId, folderId: placement.folderId,
                folderWorkspace: { t: 'workspaceRef', serverId: targetServerId, workspaceRefId: `checkout-${target}` },
                workspace: undefined, workspaceScopeHint: workspace } });
        const mount = () => renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId, draftId });
        const readChip = (screen: Awaited<ReturnType<typeof mount>>, key: string) => {
            const current = screen.getCurrent();
            const props = current.variant === 'simple' ? current.simpleProps : current.wizardProps.footer;
            return props.agentInputExtraActionChips?.find(chip => chip.key === key)?.collapsedOptionsPopover;
        };
        let screen = await mount();
        try {
            for (const serverId of mode === 'two Homes' ? [homeAScopeId, homeBScopeId] : [homeAScopeId]) {
                const account = await captureLazyActionAccountContext(serverId);
                try {
                    await fetchAndApplySessionOrganizationSnapshot({ credentials: account.credentials, serverId: account.serverId,
                        requestAtEndpoint: account.request, request: { includeTags: true } });
                } finally { account.dispose(); }
            }
            const { useNewSessionOrganizationPlacement } = await import('../organization/useNewSessionOrganizationPlacement');
            const selection = await renderHook(() => useNewSessionOrganizationPlacement({
                serverId: targetServerId, executionTarget: { serverId: targetServerId, machineId: 'machine-b' },
                directory: '/workspace/project', initialPlacement: placement,
            }));
            try {
                await vi.waitFor(() => {
                    expect(selection.getCurrent().sections.find(section => section.address.sectionId === placement.folderId)?.project)
                        .toMatchObject({ t: 'workspaceRef', workspaceRefId: `checkout-${target}` });
                    expect(selection.getCurrent().folderTargets.some(folder => folder.folderId === placement.folderId)).toBe(true);
                });
            } finally { await selection.unmount(); }
            await vi.waitFor(() => expect(readChip(screen, 'organization-folder')?.label).toBe(`Nested ${target}`));
            await act(async () => {
                const tags = readChip(screen, 'organization-tags');
                const root = tags?.rootStep;
                const tag = root?.sections?.flatMap(section => section.kind === 'static' ? section.options : [])
                    .find(option => option.id === placement.tagIds[0]);
                expect(tag?.onSelect).toBeTypeOf('function');
                tag?.onSelect?.();
                const current = screen.getCurrent();
                (current.variant === 'simple' ? current.simpleProps : current.wizardProps.footer).setSessionPrompt('Folder placement');
            });
            await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })?.organizationPlacement).toEqual(placement));
            await flushSessionDraftLocally({ scope, address });
            await screen.unmount();
            await reloadSessionDraftFromLocalPersistence({ scope, address });
            routeBoundary.params = buildNewSessionDraftContinueRoute(draftId, scope).params;
            screen = await mount();
            await vi.waitFor(() => {
                expect(readChip(screen, 'organization-folder')?.label).toBe(`Nested ${target}`);
                expect(readChip(screen, 'organization-tags')?.label).toBe(`Tag ${target}`);
            });
            const { getConnectedAccountCatalogValue } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
            await vi.waitFor(() => expect(getConnectedAccountCatalogValue({ serverId: targetServerId, accountId: `account-${target}` }, 'purposes'))
                .toMatchObject({ status: 'ready', stale: false }));
            socketBoundary.result = { type: 'success', disposition: 'created', sessionId: 'folder-placement-created',
                executionTarget: { serverId: targetServerId, machineId: 'machine-b' }, organizationPlacement: placement,
                initialInput: { status: 'accepted', localId: 'folder-placement-input' } };
            await act(async () => { await readProductionCreateAction(screen.getCurrent())(); });
            expect(sessionSpawnCalls(), JSON.stringify({ failure: readStartFailure(screen.getCurrent())?.text,
                alerts: modalBoundary.alert.mock.calls })).toMatchObject([
                { serverUrl: target === 'b' ? homeB.serverUrl : homeA.serverUrl, input: { organizationPlacement: placement } },
            ]);
        } finally { await screen.unmount(); }
    });

    it('keeps a choice made for one start through a reopened draft and a refused start', async () => {
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { buildNewSessionDraftContinueRoute } = await import('@/components/sessions/drafts/newSessionDraftNavigation');
        const { flushSessionDraftLocally, reloadSessionDraftFromLocalPersistence } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: true } } } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        // Not homeA: until the arrangement returns, that still is the Home of the case before.
        let homeIdentity: string | null = null;
        sessionHttpBoundary = async (url, init) => {
            const { pathname } = new URL(url);
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities, serverIdentity: { serverIdentityId: homeIdentity } } });
            if (pathname === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'account-a' });
            if (pathname === '/v2/account/session-drafts/list') return Response.json({ items: [] });
            if (pathname === '/v2/account/session-drafts/read') return Response.json({ status: 'absent' });
            return coreHttp(pathname) ?? createEmptyAccountBootstrapHttpResponse(pathname, init);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('start-settings', { applyConnectionManager: true,
            beforeActivateHome: async home => { homeIdentity = home.serverIdentityId; } }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const address = { kind: 'newSession' as const, draftId };
        const startSettings = { coordinationHelperQuietReport: { afterMinutes: 30 } };
        const mount = () => renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId });
        let screen = await mount();
        const composer = () => {
            const current = screen.getCurrent();
            return current.variant === 'simple' ? current.simpleProps : current.wizardProps.footer;
        };
        const options = () => composer().agentInputExtraActionChips?.find(chip => chip.controlId === 'options');
        try {
            await vi.waitFor(() => expect(options()?.collapsedContentPopover).toBeDefined());
            const render = options()?.collapsedContentPopover?.renderContent;
            if (typeof render !== 'function') throw new Error('Expected the Options picker');
            const { renderScreen } = await import('@/dev/testkit');
            const picker = await renderScreen(<>{render({ requestClose: () => {}, maxHeight: 560 })}</>);
            await picker.pressByTestIdAsync('before-start.all');
            await picker.pressByTestIdAsync('before-start.coordinationHelperQuietReport');
            await picker.pressByTestIdAsync('before-start.coordinationHelperQuietReport:30');
            await picker.unmount();
            await act(async () => { composer().setSessionPrompt('Watch the deploy'); });
            await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })?.startSettings).toEqual(startSettings));
            await flushSessionDraftLocally({ scope, address });
            await screen.unmount();
            await reloadSessionDraftFromLocalPersistence({ scope, address });
            routeBoundary.params = buildNewSessionDraftContinueRoute(draftId, scope).params;

            screen = await mount();
            const oneSet = () => expect(options()?.collapsedContentPopover?.fieldValue).toBe('leveledSettings.start.set');
            await vi.waitFor(oneSet);
            const { getConnectedAccountCatalogValue } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
            await vi.waitFor(() => expect(getConnectedAccountCatalogValue(scope, 'purposes')).toMatchObject({ status: 'ready', stale: false }));
            await act(async () => { await readProductionCreateAction(screen.getCurrent())(); });
            await vi.waitFor(() => expect(readStartFailure(screen.getCurrent())).not.toBeNull());
            expect(sessionSpawnCalls(), readStartFailure(screen.getCurrent())?.text).toMatchObject([{ input: { startSettings } }]);
            oneSet();
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.startSettings).toEqual(startSettings);

            await act(async () => { await readProductionCreateAction(screen.getCurrent())(); });
            await vi.waitFor(() => expect(sessionSpawnCalls()).toHaveLength(2));
            expect(sessionSpawnCalls()[1]).toMatchObject({ input: { startSettings } });
        } finally { await screen.unmount(); }
    });

    it.each(['explicit', 'resumePrevious', 'resumeAbsent'] as const)('hydrates only the %s New Session before assigning or mounting its composer', async (entry) => {
        const draftId = '00000000-0000-4000-8000-000000000921';
        const secondId = '00000000-0000-4000-8000-000000000922';
        const heldRead = createDeferred<void>();
        const heldList = createDeferred<void>();
        const addresses: unknown[] = [];
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: true } } } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const { NewSessionDraftDocumentV2Schema } = await import('@happier-dev/protocol/drafts/sessionDraftsV2');
        const fieldId = '00000000-0000-4000-8000-000000000923';
        const document = NewSessionDraftDocumentV2Schema.parse({ v: 2, target: { kind: 'newSession', authoring: {} },
            composer: { text: { mutationId: fieldId, value: 'remembered remote input' },
                mentions: { mutationId: fieldId, value: [] }, attachments: { mutationId: fieldId, value: [] } }, extensions: {} });
        sessionHttpBoundary = async (url, init) => {
            const path = new URL(url).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities,
                    serverIdentity: { serverIdentityId: profiles.getActiveServerSnapshot().serverId } } });
            if (path === '/v2/account/session-drafts/list') { await heldList.promise; return Response.json({ items: [] }); }
            if (path === '/v2/account/session-drafts/read') {
                const { address } = JSON.parse(String(init?.body));
                addresses.push(address);
                await heldRead.promise;
                return Response.json(address.draftId === draftId && entry !== 'resumeAbsent' ? { status: 'present', record: { address, revision: 1,
                    createdAt: 1, updatedAt: 1, content: { t: 'plain', v: { v: 2, address, document } } } } : { status: 'absent' });
            }
            return coreHttp(path);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`surface-${entry}`, { applyConnectionManager: true }));
        const { storage } = await import('@/sync/domains/state/storage');
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applySettingsLocal({ newSessionDraftEntryMode: entry === 'explicit' ? 'alwaysFresh' : 'resumePrevious' });
        rememberOrdinaryNewSessionDraftId({ serverId: homeAScopeId, accountId: 'account-a' }, draftId);
        routeBoundary.params = entry === 'explicit' ? { draftId } : {};
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const element = () => React.createElement(InjectedAuthProvider, { credentials: { token: homeAToken },
            children: React.createElement(NewSessionScreen, { presentation: 'embedded' }) });
        const screen = await renderScreen(element());
        try {
            await vi.waitFor(() => expect(addresses).toEqual([{ kind: 'newSession', draftId }]));
            expect(screen.root.findAllByType(AgentInput)).toHaveLength(0);
            expect(routeBoundary.params.draftId).toBe(entry === 'explicit' ? draftId : undefined);
            await act(async () => { heldRead.resolve(); });
            await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
            if (entry === 'resumeAbsent') {
                expect(routeBoundary.params.draftId).toEqual(expect.any(String));
                expect(routeBoundary.params.draftId).not.toBe(draftId);
            } else expect(routeBoundary.params.draftId).toBe(draftId);
            const composer = screen.root.findByType(AgentInput);
            expect(composerText(composer)).toBe(entry === 'resumeAbsent' ? '' : 'remembered remote input');
            await act(async () => { composer.props.onChangeText('newer local input'); });
            await screen.update(element());
            expect(screen.root.findByType(AgentInput)).toBe(composer);
            expect(composerText(screen.root.findByType(AgentInput))).toBe('newer local input');
            routeBoundary.params = { draftId: secondId };
            await screen.update(element());
            await vi.waitFor(() => expect(addresses).toContainEqual({ kind: 'newSession', draftId: secondId }));
            expect(routeBoundary.params.draftId).toBe(secondId);
            await act(async () => { sync!.disconnectServer(); });
            expect(screen.root.findAllByType(AgentInput)).toHaveLength(0);
        } finally { heldRead.resolve(); heldList.resolve(); await screen.unmount(); }
    });

    it('keeps one New Session composer for a Home draft through image paste and deletion', async () => {
        const { SessionDraftMutateRequestV2Schema, SessionDraftMutateResponseV2Schema } = await import('@happier-dev/protocol/drafts/sessionDraftsV2');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: true } } } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const records = new Map<string, Extract<import('@happier-dev/protocol/drafts/sessionDraftsV2').SessionDraftMutateResponseV2, { status: 'updated' }>['record']>();
        sessionHttpBoundary = async (url, init) => {
            const path = new URL(url).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities, serverIdentity: { serverIdentityId: profiles.getActiveServerSnapshot().serverId } } });
            if (path === '/v2/account/session-drafts/list') return Response.json({ items: [] });
            if (path === '/v2/account/session-drafts/read') {
                const { address } = JSON.parse(String(init?.body));
                const record = records.get(address.draftId);
                return Response.json(record ? { status: record.content === null ? 'deleted' : 'present', record } : { status: 'absent' });
            }
            if (path === '/v1/account/session-drafts/mutate' || path === '/v2/account/session-drafts/mutate') {
                const input = SessionDraftMutateRequestV2Schema.parse(JSON.parse(String(init?.body)));
                if (input.address.kind !== 'newSession') throw new Error('Expected a New Session draft');
                const current = records.get(input.address.draftId);
                if ((current?.revision ?? 'absent') !== input.expectedRevision) return Response.json({ status: 'conflict', current: current ?? { status: 'absent' } });
                const result = SessionDraftMutateResponseV2Schema.parse({ status: 'updated', record: {
                    address: input.address, revision: (current?.revision ?? 0) + 1, createdAt: 1, updatedAt: Date.now(), content: input.content,
                } });
                if (result.status !== 'updated') throw new Error('Expected updated draft');
                records.set(input.address.draftId, result.record);
                return Response.json(result);
            }
            return coreHttp(path);
        };
        accountHttpSettings = { experiments: true, featureToggles: { 'attachments.uploads': true } };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('composer-image-delete', { applyConnectionManager: true }));
        const { storage } = await import('@/sync/domains/state/storage');
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'attachments.uploads': true } });
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = '00000000-0000-4000-8000-000000000941';
        const address = { kind: 'newSession' as const, draftId };
        const { getSessionDraftSnapshot, writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: { text: 'Describe this picture' } });
        await saveForegroundDraft(scope, address);
        storage.getState().applySettingsLocal({ newSessionDraftEntryMode: 'resumePrevious' });
        rememberOrdinaryNewSessionDraftId(scope, draftId);
        routeBoundary.params = { draftId, draftOrigin: 'ordinary' };
        const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { NewSessionDraftComposerActions } = await import('@/components/sessions/drafts/NewSessionDraftComposerActions');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { MultiTextInput } = await import('@/components/ui/forms/MultiTextInput');
        const { HomeIdleResettle } = await import('@/components/atmosphere/HomeIdleResettle');
        const { useAtmosphereResettlePaused } = await import('@/components/atmosphere/atmosphereStage');
        let resettlePaused: boolean | undefined;
        function PlaybackProbe() { resettlePaused = useAtmosphereResettlePaused(); return null; }
        const navigation = { push: routeBoundary.push, replace: routeBoundary.replace, back: () => {} };
        let currentHomeFocus = true;
        const element = (routeOpen: boolean, homeFocused = !routeOpen) => {
            currentHomeFocus = homeFocused && !routeOpen;
            return <InjectedAuthProvider credentials={{ token: homeAToken }}>
                <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/', focused: homeFocused, isFocused: () => currentHomeFocus, visible: !routeOpen, navigation }}>
                    <HubComposerSection suggestions="tiles" />
                    <HomeIdleResettle picture={null} focused={currentHomeFocus} writing={false} sending={false} />
                    <PlaybackProbe />
                </DestinationInstanceContext.Provider>
                {routeOpen ? <NewSessionScreen presentation="screen" /> : null}
            </InjectedAuthProvider>;
        };
        const screen = await renderScreen(element(false));
        modalBoundary.show.mockClear();
        try {
            expect(screen.findByTestId('hub-composer.open')?.props.accessibilityValue?.text).toBeTruthy();
            expect(resettlePaused).toBe(true);
            await act(async () => { screen.findByTestId('hub-composer.open')!.props.onFocus(); });
            await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
            const homeComposer = screen.root.findByType(AgentInput);
            expect(composerText(homeComposer)).toBe('Describe this picture');
            expect(resettlePaused).toBe(true);
            await screen.update(element(false, false));
            expect(screen.root.findByType(AgentInput)).toBe(homeComposer);
            await screen.update(element(true));
            await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
            await vi.waitFor(() => expect(screen.root.findByType(MultiTextInput).props.onFilesPasted).toBeTypeOf('function'));
            const input = screen.root.findByType(MultiTextInput);
            // Clipboard delivery is the browser boundary; New Session intake,
            // draft persistence, tray projection and reference insertion stay real.
            await act(async () => {
                await input.props.onFilesPasted([new File([new Uint8Array([1])], 'diagram.png', { type: 'image/png' })]);
            });
            expect(screen.root.findByType(AgentInput).props.attachmentRowItems).toMatchObject([{ attachmentId: expect.any(String), status: 'pending' }]);
            expect(screen.root.findByType(MultiTextInput).props.references).toMatchObject([{ readableMarker: '[Image #1]', state: 'ready' }]);
            expect(getSessionDraftSnapshot(scope, address)?.conflict).toBeNull();
            let deletion!: Promise<void>;
            await act(async () => { deletion = screen.findByType(NewSessionDraftComposerActions).props.onDelete(); });
            const review = await readDraftDeletionReview();
            expect(records.get(draftId)?.content).not.toBeNull();
            // Present-user confirmation now goes through the Action review host.
            await act(async () => { review.onAnswer(true); await deletion; });
            expect(getSessionDraftSnapshot(scope, address)).toBeNull();
            expect(records.get(draftId)?.content).toBeNull();
            await screen.update(element(false));
            await act(async () => { screen.findByTestId('hub-composer.open')!.props.onFocus(); });
            await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
            expect(composerText(screen.root.findByType(AgentInput))).toBe('');
            expect(screen.root.findByType(AgentInput).props.attachmentRowItems).toEqual([]);
            expect(getSessionDraftSnapshot(scope, address)).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('accepts immediate Home typing and keeps every character when the editor opens', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = async url => coreHttp(new URL(url).pathname);
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('home-composer-first-keys', { applyConnectionManager: true }));
        const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
        const { AtmosphereBandBoundary } = await import('@/components/atmosphere/atmosphereBandBoundary');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const navigation = { push: routeBoundary.push, replace: routeBoundary.replace, back: () => {} };
        // Home's hero is placed by this box, so it is always the composer on screen.
        const boundary = { ref: React.createRef<View>(), onLayout: () => {}, onFocusChange: () => {} };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/', focused: true, isFocused: () => true, visible: true, navigation }}>
                <AtmosphereBandBoundary.Provider value={boundary}><HubComposerSection suggestions="none" /></AtmosphereBandBoundary.Provider>
            </DestinationInstanceContext.Provider>
        </InjectedAuthProvider>, { createNodeMock: ({ props }) => props.testID === 'new-session-composer-band' ? {} : null });
        try {
            const input = screen.findByTestId('hub-composer.open')!;
            expect(screen.root.findAllByType(AgentInput)).toHaveLength(0);
            expect(input.props.onChangeText).toBeTypeOf('function');
            expect(input.props.editable).toBe(true);
            await act(async () => {
                input.props.onFocus();
                input.props.onChangeText('R');
                input.props.onChangeText('Review the patch');
            });
            await vi.waitFor(() => expect(composerText(screen.root.findByType(AgentInput))).toBe('Review the patch'));
            await vi.waitFor(() => expect(screen.findByTestId('hub-composer.open')).toBeNull());
            expect(boundary.ref.current).not.toBeNull();
        } finally { await screen.unmount(); }
    });

    it.each(['plain', 'e2ee'] as const)('starts twice from fresh %s Home with Claude installed on the newly paired Machine', async mode => {
        const { ASSET_PACK_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const { packAssetKey } = await import('@/components/store/catalog/resolveAssetPackPickerData');
        const { createLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { storage } = await import('@/sync/domains/state/storage');
        const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
        const { AtmosphereBandBoundary } = await import('@/components/atmosphere/atmosphereBandBoundary');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { AgentInput } = await import('@/components/sessions/agentInput');

        routeBoundary.params = {};
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const secret = mode === 'e2ee' ? new Uint8Array(32).fill(17) : null;
        const recoverySecret = secret ? Buffer.from(secret).toString('base64url') : undefined;
        const { createConnectedPurposeCatalogHttpBoundary } = await import('@/dev/testkit/harness/connectedAccountCatalogBoundary');
        const purposes = createConnectedPurposeCatalogHttpBoundary({
            mode, material: secret ? { type: 'legacy', secret } : null,
        });
        const { Encryption } = await import('@/sync/encryption/encryption');
        const fixtureEncryption = secret ? await Encryption.create(secret) : null;
        if (fixtureEncryption) {
            const { MachineEncryption } = await import('@/sync/encryption/machineEncryption');
            const { EncryptionCache } = await import('@/sync/encryption/encryptionCache');
            socketBoundary.machineRpcCipher = new MachineEncryption('machine-b', await fixtureEncryption.openEncryption(null), new EncryptionCache());
        }
        const { createPlainSessionCurrentProjectionRecordFixture, createSessionDataKeyFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { sealSessionOwnerMetadataEnvelopeV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
        const { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { AsyncLocalStorage } = await import('node:async_hooks');
        const sendAttempt = new AsyncLocalStorage<number>();
        const settingsGets: number[] = [];
        const settingsOpens: number[] = [];
        const originalOpen = Encryption.prototype.openFetchedAccountSettings;
        const spy = vi.spyOn(Encryption.prototype, 'openFetchedAccountSettings').mockImplementation(function (this: InstanceType<typeof Encryption>, ciphertext) {
            const attempt = sendAttempt.getStore();
            if (ciphertext === (content.t === 'encrypted' ? content.c : null) && attempt !== undefined && born.length <= attempt) settingsOpens.push(attempt);
            return originalOpen.call(this, ciphertext);
        });
        onTestFinished(() => { spy.mockRestore(); });
        const fixtureSettings = { useEnhancedSessionWizard: true, newSessionWizardColumnsEnabled: false };
        const content = secret ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            kind: 'account_settings', material: { type: 'legacy', secret }, payload: fixtureSettings,
            writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, randomBytes: length => new Uint8Array(length).fill(17),
        }) } : { t: 'plain', v: fixtureSettings };
        const sessions = new Map<string, ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture>>();
        let paired: Awaited<ReturnType<typeof createSessionCreationActionHttpBoundary>> | undefined;
        sessionHttpBoundary = async (url, init) => {
            const path = new URL(url).pathname;
            if (path === '/v2/account/settings' && (!init?.method || init.method === 'GET')) {
                const attempt = sendAttempt.getStore();
                if (attempt !== undefined && born.length <= attempt) settingsGets.push(attempt);
                return Response.json({ content, version: 44 });
            }
            if (path === purposes.path) return purposes.handle(url, init);
            if (path.startsWith('/v2/sessions/alpha-start-')) {
                const session = sessions.get(path.slice('/v2/sessions/'.length));
                if (session) return Response.json({ session });
            }
            const transcriptSessionId = /^\/v1\/sessions\/(alpha-start-\d+)\/messages$/.exec(path)?.[1];
            if (transcriptSessionId && sessions.has(transcriptSessionId)) {
                return Response.json({ messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
            }
            if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness' && secret) {
                return Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret }));
            }
            if (path === '/v1/account/project-rows/list' && secret) {
                return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
            }
            if (path === '/v1/machines') return Response.json(paired ? [paired.projectMachineRow(init)] : []);
            if (path === '/v1/machines/read-batch') {
                return createMachineReadBatchResponseFixture(init?.body, id => paired && id === paired.machine.id
                    ? paired.projectMachineRow(init) : null);
            }
            if (paired && path === '/v1/machines/machine-b') return paired.handle(new URL(url), init);
            return coreHttp(path);
        };
        const arranged = await arrangeFocusedHomeA(`alpha-first-start-${mode}`, { applyConnectionManager: true, recoverySecret });
        const { homeAScopeId, homeA, credentials } = arranged;
        const account = await captureLazyActionAccountContext(homeAScopeId);
        onTestFinished(account.dispose);
        const machine = createMachineFixture({ id: 'machine-b', activeAt: Date.now(),
            metadata: { host: 'newly-paired', platform: 'linux', happyCliVersion: '0.0.0-test',
                happyHomeDir: '/workspace/.happy', homeDir: '/workspace' },
        });
        const born: unknown[] = [];
        paired = await createSessionCreationActionHttpBoundary({
            account, machineId: machine.id, machine, tokenEpoch: 1,
            prepareSessionSpawnNewInput: createPrepareSessionSpawnInput({ token: credentials.token, sessionId: '', mode, ctx: null },
                { serverId: homeA.serverIdentityId!, serverHttpBaseUrl: homeA.serverUrl }, {
                    spawnConnectedServicesList: (input, context) => listSpawnConnectedServicesForActions({ ...input, signal: context?.signal }),
                }),
            sessionSpawnNew: async ({ admittedInput }) => {
                const sessionId = `alpha-start-${born.length + 1}`;
                const row = createPlainSessionCurrentProjectionRecordFixture({
                    id: sessionId, active: true, activeAt: Date.now(),
                    metadata: { path: '/workspace', host: 'newly-paired', machineId: machine.id, flavor: 'claude' },
                });
                if (fixtureEncryption && secret && row.ownerMetadata?.t === 'plain') {
                    const key = createSessionDataKeyFixture(born.length + 7);
                    await fixtureEncryption.initializeSessions(new Map([[sessionId, key]]));
                    const cipher = fixtureEncryption.getSessionEncryption(sessionId);
                    if (!cipher) throw new Error('Expected the new Session cipher');
                    sessions.set(sessionId, {
                        ...row, encryptionMode: 'e2ee',
                        dataEncryptionKey: encodeBase64(await fixtureEncryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' }), 'base64'),
                        metadata: await cipher.encryptRaw(JSON.parse(row.metadata)),
                        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                            material: { type: 'legacy', secret }, ownerMetadata: row.ownerMetadata.v,
                            writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE,
                            randomBytes: length => new Uint8Array(length).fill(17),
                        }),
                    });
                } else {
                    sessions.set(sessionId, row);
                }
                born.push(admittedInput);
                return { type: 'success', disposition: 'created', sessionId,
                    executionTarget: { serverId: homeAScopeId, machineId: machine.id },
                    organizationPlacement: { folderId: null, tagIds: [] },
                    initialInput: { status: 'accepted', localId: `input-${born.length}` } };
            },
        });
        sessionCreationHttpBoundaries.set(new URL(homeA.serverUrl).origin, paired);
        const inventory = createDeferred<void>();
        socketBoundary.cliInventory = () => inventory.promise;
        // The account had no Machine until its just-paired row arrived through Sync.
        await sync!.refreshMachinesThrottled({ force: true });
        await vi.waitFor(() => expect(storage.getState().machines[machine.id]?.metadata?.host).toBe('newly-paired'));
        const navigation = { push: routeBoundary.push, replace: routeBoundary.replace, back: () => {} };
        const band = { ref: React.createRef<View>(), onLayout: () => {}, onFocusChange: () => {} };
        const mountHome = () => renderScreen(<InjectedAuthProvider credentials={credentials}>
            <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} },
                pathname: '/', focused: true, isFocused: () => true, visible: true, navigation }}>
                <AtmosphereBandBoundary.Provider value={band}>
                    <HubComposerSection suggestions="none" />
                </AtmosphereBandBoundary.Provider>
            </DestinationInstanceContext.Provider>
        </InjectedAuthProvider>, { createNodeMock: ({ props }) => props.testID === 'new-session-composer-band' ? {} : null });
        const expression = { kind: 'pack_asset' as const, packId: 'launch-crew', assetId: 'launch-stamp', version: '2', label: 'launchstamp' };
        storage.getState().applyArtifacts([{
            id: expression.packId, title: 'Launch Crew', isDecrypted: true,
            rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Launch Crew' },
            body: JSON.stringify({ kind: 'asset', version: expression.version, itemType: 'emoji', items: [{
                id: expression.assetId, label: expression.label, mediaType: 'image/png', contentBase64: 'Z2lm',
            }] }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }]);
        const { readRetainedAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
        await vi.waitFor(() => expect(readRetainedAccountSettingsRawSnapshot({ serverId: homeAScopeId, accountId: 'account-a' }))
            .toMatchObject({ version: 44, raw: fixtureSettings }));
        for (const [index, prompt] of ['First prompt from Home', 'Second prompt after the first Session'].entries()) {
            const screen = await mountHome();
            try {
                const input = screen.findByTestId('hub-composer.open')!;
                await act(async () => { input.props.onFocus(); input.props.onChangeText(prompt); });
                const composer = () => screen.root.findByType(AgentInput);
                const start = () => screen.findHostByTestId('new-session-composer-send');
                await vi.waitFor(() => {
                    expect(composerText(composer())).toBe(prompt);
                    expect(composer().props.agentType).toBe('claude');
                    expect(start()?.props.accessibilityState?.disabled, composer().props.connectionStatus?.text).toBe(false);
                }, { timeout: 5000 });
                if (index === 0) {
                    const text = `${prompt} :${expression.label.slice(0, -1)}`;
                    const editor = screen.findAllByTestId('new-session-composer-input').find(node =>
                        typeof node.props.onStateChange === 'function' && typeof node.props.onChangeText === 'function');
                    if (!editor) throw new Error('Expected the mounted New Session editor');
                    await act(async () => {
                        editor.props.onFocus?.();
                        editor.props.onChangeText(text);
                        editor.props.onStateChange({ text, selection: { start: text.length, end: text.length } });
                    });
                    const row = `agent-input-command-menu:list:command-menu-root:option:expression:pack:${packAssetKey(expression)}`;
                    await vi.waitFor(() => expect(screen.findByTestId(row)).not.toBeNull());
                    await screen.pressByTestIdAsync(row);
                }
                sendAttempt.run(index, () => screen.pressByTestId('new-session-composer-send'));
                if (index === 0) {
                    // Which Agent this computer can run is still open: the Send is held until it answered.
                    await act(async () => { await Promise.resolve(); });
                    expect(born).toHaveLength(0);
                    inventory.resolve();
                }
                await vi.waitFor(() => {
                    expect(born.length + modalBoundary.confirm.mock.calls.length, composer().props.connectionStatus?.text).toBeGreaterThan(index);
                }, { timeout: 5000 });
                expect(modalBoundary.confirm, 'An unanswered inventory check must not ask to install the Agent').not.toHaveBeenCalled();
                expect(born).toHaveLength(index + 1);
                expect(settingsGets).toEqual([]);
                expect(settingsOpens).toEqual([]);
                if (index === 0) {
                    expect(born.at(-1)).toMatchObject({ initialInput: {
                        text: expect.stringMatching(/^First prompt from Home\s*$/u),
                        structuredInput: { composerAttachments: [expect.objectContaining({ value: expression })] },
                    } });
                } else {
                    expect(born.at(-1)).toMatchObject({ initialInput: { text: prompt } });
                }
                // Embedded Home pushes the Session so the Home composer remains in navigation history.
                await vi.waitFor(() => expect(routeBoundary.push.mock.calls.at(-1)?.[0]).toEqual(
                    expect.stringContaining(`alpha-start-${index + 1}`)), { timeout: 5000 });
                inventory.resolve();
            } finally {
                inventory.resolve();
                await screen.unmount();
            }
        }
    });

    it.each(['Machine', 'Home', 'Home wizard section', 'Home wizard footer', 'Home pinned draft', 'Home unpinned draft'] as const)(
        'opens the Cursor vendor model picker or sends a resumed draft on the %s as the requester', async entryPoint => {
        const { BUNDLED_CANONICAL_AGENT_DECLARATIONS } = await import('@/agents/registry/generatedBundledPluginEntries');
        const { AgentModelsProbeObservationSchema } = await import('@happier-dev/protocol/capabilities');
        const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
        const { parseToken } = await import('@/utils/auth/parseToken');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const declaration = BUNDLED_CANONICAL_AGENT_DECLARATIONS.cursor;
        if (!declaration) throw new Error('Expected the bundled Cursor contribution');
        const { identity, capabilities, cloudSession } = declaration;
        const agentId = identity.localId;
        const qualifiedId = buildQualifiedPluginContributionKey(identity);
        const agentTarget = { kind: 'agent' as const, identity };
        const targetKey = buildBackendTargetKeyV2(agentTarget);
        socketBoundary.exactTeamProjection = buildDeferredDaemonProjectionSections(
            DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
                projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
                    [agentId]: { id: agentId, identity, title: 'Cursor', isBuiltIn: true, capabilities, cloudSession },
                } }, projectionDigest: 'a'.repeat(64),
            }),
        );

        accountHttpSettings = { useEnhancedSessionWizard: true, backendEnabledByTargetKey: { [targetKey]: true } };
        const machineId = 'machine-b';
        const requests: unknown[] = [];
        const onHome = entryPoint !== 'Machine';
        const wizardSection = entryPoint === 'Home wizard section';
        const wizardFooter = entryPoint === 'Home wizard footer';
        const sendsDraft = entryPoint === 'Home pinned draft' || entryPoint === 'Home unpinned draft';
        const starts: { requestId: string; input: unknown }[] = [];
        const availableModels = [{ id: 'vendor-cloud-model', name: 'Cursor hosted fixture model', searchRank: 0 },
            ...Array.from({ length: wizardSection ? 8 : 0 }, (_, index) => ({
                id: `vendor-model-${index + 2}`, name: `Cursor hosted model ${index + 2}`, searchRank: index + 1,
            }))];
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const { createConnectedPurposeCatalogHttpBoundary } = await import('@/dev/testkit/harness/connectedAccountCatalogBoundary');
        const { qualifyPluginContributionReferenceV1 } = await import('@happier-dev/protocol/plugins/contribution-identity');
        const purpose = declaration.connectedAccounts!.find(item => item.materializationKinds?.includes('httpHeaders'))!;
        const service = qualifyPluginContributionReferenceV1(purpose.service, identity.pluginId);
        const accountId = 'cursor-owner-account';
        const { getConnectedAccountCatalogValue } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
        const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
        const connectedProfile = AccountProfileSchema.parse({ id: 'account-a', connectedAccountsV4: [{
            ref: { service, accountId }, revisionSemantics: 'revisioned', credentialRevision: `csr_${'a'.repeat(22)}`,
            status: 'connected', kind: 'token', authenticationModeId: 'api-key',
            configurationReady: true, configurationRevision: null, displayName: 'Cursor Cloud', providerIdentity: {}, expiresAt: null,
        }] });
        const purposes = createConnectedPurposeCatalogHttpBoundary({ initialValue: {
            v: 1, bindings: [{ purpose: { consumer: identity, purpose: purpose.purpose },
                target: { kind: 'account', account: { service, accountId } } }],
        } });
        const result = {
            source: 'dynamic', items: availableModels.map(({ id, name, searchRank }) => ({ id, label: name, searchRank })),
            probeObservation: AgentModelsProbeObservationSchema.parse({ agentId: qualifiedId, source: 'dynamic', availableModels,
                supportsFreeform: false, runtimeDescriptorV1Accepted: true }),
        };
        let refusal: 'cloud_credential_missing' | 'credential_unavailable' | undefined =
            wizardSection || wizardFooter ? undefined : 'cloud_credential_missing';
        const { homeAScopeId, credentials } = await arrangeFocusedHomeA(`cursor-cloud-catalog-${entryPoint.toLowerCase().replaceAll(' ', '-')}`, {
            applyConnectionManager: true,
            beforeActivateHome: async (home) => {
                if (onHome) {
                    const { projectExternalActionResponseEnvelopeV1 } = await import('@happier-dev/protocol/actions/externalActionApi');
                    const { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } = await import('@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1');
                    const { buildServerFeaturesResponse } = await import('@/hooks/server/serverFeaturesTestUtils');
                    const features = buildServerFeaturesResponse();
                    features.capabilities.connectedServices.qualifiedAccounts = { protocolVersion: 4 };
                    features.capabilities.encryption.storagePolicy = 'optional';
                    sessionHttpBoundary = async (rawUrl, init) => {
                        const url = new URL(rawUrl);
                        if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
                            return Response.json({ ...features, features: { ...features.features,
                                encryption: { ...features.features.encryption, plaintextStorage: { enabled: true } },
                            }, capabilities: { ...features.capabilities,
                                serverIdentity: { serverIdentityId: home.serverIdentityId },
                                accountStoredContentCompatibility: {
                                    v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                                    currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                                    declarationTransport: 'http-header-and-socket-auth-v1',
                                },
                            } });
                        }
                        if (url.pathname === '/v1/actions/session.spawn_new') {
                            const { input, requestId } = JSON.parse(String(init?.body));
                            starts.push({ input, requestId });
                            return Response.json(projectExternalActionResponseEnvelopeV1({
                                v: 1, actionId: 'session.spawn_new', requestId,
                                execution: { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' },
                            }));
                        }
                        if (url.pathname === '/v1/actions/agents.models.list') {
                            const authorization = new Headers(init?.headers).get('authorization') ?? '';
                            expect(parseToken(authorization.replace(/^Bearer /, ''))).toBe('account-a');
                            const { input, requestId } = JSON.parse(String(init?.body));
                            requests.push(input);
                            // Stop an adaptive layout loop on the second read so the count assertion can report it.
                            const readRefusal = refusal ?? (wizardSection && requests.length > 1 ? 'credential_unavailable' : undefined);
                            return Response.json(projectExternalActionResponseEnvelopeV1({
                                v: 1, actionId: 'agents.models.list', requestId,
                                execution: readRefusal ? { ok: false, errorCode: readRefusal, error: readRefusal } : { ok: true, result },
                            }));
                        }
                        if (url.pathname === '/v1/account/profile') return Response.json(connectedProfile);
                        return await purposes.handle(rawUrl, init) ?? coreHttp(url.pathname);
                    };
                    return;
                }
                const http = await createExternalActionAccountHttpBoundary({
                    serverUrl: home.serverUrl, serverIdentityId: home.serverIdentityId!, accountId: 'account-a',
                    machineId, actionId: 'agents.models.list', tokenEpoch: 1, requesterInvocation: 'required',
                    custodian: { accountId: 'installed-custodian', displayName: 'Shared controller' }, sharedMachineRole: 'use',
                    execute(input, context) {
                        expect(parseToken(context.requesterAccountContext.token)).toBe('account-a');
                        requests.push(input);
                        return result;
                    },
                });
                sessionHttpBoundary = async (url, init) => await http.handle(new URL(url), init) ?? coreHttp(new URL(url).pathname);
            },
        });
        await vi.waitFor(() => {
            expect(storage.getState().settings.useEnhancedSessionWizard).toBe(true);
            if (onHome) expect(storage.getState().machines[machineId]).toBeUndefined();
            else expect(storage.getState().machines[machineId]?.id).toBe(machineId);
        });
        if (onHome) {
            // The profile can persist the default public descriptor before this fixture equips the Home.
            const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            expect(await getServerFeaturesSnapshot({ serverId: homeAScopeId, force: true })).toMatchObject({
                status: 'ready', features: { features: { encryption: { plaintextStorage: { enabled: true } } } },
            });
        }
        routeBoundary.params = { ...(onHome ? {} : { machineId }), spawnServerId: homeAScopeId,
            backendTarget: JSON.stringify(agentTarget), backendTargetKey: targetKey };
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        storage.getState().activateProfileScope(scope);
        await storage.getState().activateSettingsScope(scope);
        storage.getState().applySettings(storage.getState().settings, 1);
        const draftId = crypto.randomUUID();
        const record = { kind: 'artifact', id: 'release-notes' };
        const pinned = entryPoint === 'Home pinned draft';
        const reopenDraft = async () => {
            const drafts = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
            const { createAppShellAction } = await import('@/sync/ops/actions/appShellAction');
            await drafts.flushSessionDraftLocally({ scope, address: { kind: 'newSession', draftId } });
            drafts.resetSessionDraftRepositoryForTests();
            await expect(createAppShellAction()({
                actionId: 'session.draft.open', input: { draftId }, context: { surface: 'ui', serverId: scope.serverId },
            })).resolves.toEqual({ status: 'opened', draftId });
            const route = routeBoundary.push.mock.calls.at(-1)?.[0] as { params: Record<string, string> };
            routeBoundary.params = route.params;
        };
        if (sendsDraft) {
            const { writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            writeNewSessionDraftToRepository({ scope, draftId, draft: {
                input: 'Check the release details', selectedMachineId: null, selectedPath: null, directoryKind: 'managed',
                targetServerId: scope.serverId,
                backendNewSessionOptionStateByTargetKey: { [targetKey]: {
                    cloudSelected: true,
                    providerEnvironment: { selection: { savedEnvironmentId: 'env_fixture' } },
                } },
                selectedProfileId: null, selectedSecretId: null, agentType: 'cursor', agentTarget,
                permissionMode: 'default', acpSessionModeId: null, updatedAt: Date.now(),
                ...(pinned ? { recordAssociation: record } : {}),
            } });
            await reopenDraft();
        }
        const { Pressable } = await import('react-native');
        const { NewSessionWizard } = await import('../components/NewSessionWizard');
        const { OverlayPortalHost, OverlayPortalProvider } = await import('@/components/ui/popover/OverlayPortal');
        const { NewSessionModelSelectionContent } = await import('../components/NewSessionModelSelectionContent');
        const { createPersonalSessionModelSelection } = await import('@happier-dev/protocol/providers/selection/v2');

        function ComposerInputPickers() {
            const model = useNewSessionScreenModel({ draftId });
            const [open, setOpen] = React.useState<'where' | 'model' | 'wizard' | null>(null);
            const where = model.variant === 'wizard' ? model.wizardProps.footer.machinePopover : model.simpleProps.machinePopover;
            const agent = model.variant === 'wizard' ? model.wizardProps.agent : null;
            const selectedAgent = agent?.agentPickerSelectedOptionId;
            const close = React.useCallback(() => setOpen(null), []);
            if (open === 'wizard' && model.variant === 'wizard') {
                return <NewSessionWizard {...model.wizardProps}
                    sectionPresentation={wizardFooter ? { models: 'dropdown' } : model.wizardProps.sectionPresentation}
                />;
            }
            return <>
                <Pressable testID="c11-show-wizard" onPress={() => setOpen('wizard')} />
                <Pressable testID="c11-open-where" accessibilityLabel={selectedAgent} onPress={() => { where?.onRequestOpen?.(); setOpen('where'); }} />
                <Pressable testID="c11-open-model" onPress={() => setOpen('model')} />
                <Pressable testID="c11-close-model" onPress={close} />
                {sendsDraft ? <Pressable testID="send-reopened-cloud-draft"
                    onPress={() => (model.variant === 'wizard' ? model.wizardProps.footer.handleCreateSession : model.simpleProps.handleCreateSession)()}
                /> : null}
                {agent ? <View testID="c11-picked-model"
                    accessibilityLabel={agent.modelSelection?.ref.modelId ?? agent.modelMode} /> : null}
                <View testID="c11-options" accessibilityHint={(model.variant === 'wizard' ? model.wizardProps.footer : model.simpleProps)
                    .agentInputExtraActionChips?.find(chip => chip.controlId === 'options')?.collapsedAction?.({ tint: '#000' } as never)?.subtitle} />
                {open === 'where' && (typeof where?.renderContent === 'function'
                    ? where.renderContent({ requestClose: close, maxHeight: 420, inline: true }) : where?.renderContent)}
                {open === 'model' && agent ? <NewSessionModelSelectionContent
                    onOpenChange={agent.onModelPickerOpenChange}
                    modelOptionsProbe={agent.modelOptionsProbe}
                    presentation="expanded"
                    modelOptions={agent.modelOptions}
                    selectedModelId={agent.modelMode}
                    selectedModelSelection={agent.modelSelection}
                    selectedIndicatorColor="black"
                    selectedBackendEntry={agent.selectedBackendEntry}
                    declarationContext={agent.declarationContext}
                    providerProjectionAuthoritative={false}
                    onSelectModel={agent.setModelMode}
                    onSelectSelection={(ref, binding) => {
                        const selection = ref ? createPersonalSessionModelSelection(ref, Date.now()) : null;
                        if (binding) agent.setModelSelection?.(selection, binding);
                        else agent.setModelSelection?.(selection);
                    }}
                /> : null}
            </>;
        }

        const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const Context = sendsDraft ? await createMountedCurrentUiContextWrapper() : React.Fragment;
        const currentRecord = { recordRef: { ...record, id: 'another-artifact' }, recordScope: scope };
        function ActiveRecord() {
            usePublishCurrentUiContext(currentRecord);
            return null;
        }
        const composer = <InjectedAuthProvider credentials={credentials}>
            <Context>{sendsDraft ? <ActiveRecord /> : null}<ComposerInputPickers /></Context>
        </InjectedAuthProvider>;
        const restorePopoverGlobals = wizardSection || wizardFooter ? withPopoverWebGlobals() : undefined;
        onTestFinished(() => restorePopoverGlobals?.());
        let screen = wizardSection || wizardFooter
            ? await renderScreen(<OverlayPortalProvider>{composer}<OverlayPortalHost /></OverlayPortalProvider>, {
                // Test Renderer has no browser geometry for the popover anchor.
                createNodeMock: () => ({
                    offsetTop: 0, offsetHeight: 44,
                    getBoundingClientRect: () => ({ x: 80, y: 120, left: 80, top: 120, width: 44, height: 44, right: 124, bottom: 164 }),
                    focus: () => {}, blur: () => {}, addEventListener: () => {}, removeEventListener: () => {},
                    ownerDocument: { addEventListener: () => {}, removeEventListener: () => {} },
                }),
            })
            : await renderScreen(composer);
        try {
            expect(screen.findByTestId('c11-open-where')?.props.accessibilityLabel).toBe(targetKey);
            if (!sendsDraft) {
                await screen.pressByTestIdAsync('c11-open-where');
                await flushHookEffects({ frames: 2, cycles: 2 });
                expect(screen.findByTestId('new-session-where-agent-cloud'), 'Cursor Cloud can be selected in Where').not.toBeNull();
                await screen.pressByTestIdAsync('new-session-where-agent-cloud');
                expect(screen.findByTestId('new-session-where-cloud-step')).not.toBeNull();
                if (onHome) {
                    const { SelectionList } = await import('@/components/ui/selectionList');
                    await screen.pressByTestIdAsync('new-session-where-cloud-controller');
                    await vi.waitFor(() => {
                        const { sections } = screen.findByType(SelectionList).props.rootStep;
                        const rows = sections.flatMap(section => section.kind === 'static' ? section.options : []);
                        expect(rows, screen.getTextContent()).toContainEqual(expect.objectContaining({
                            testID: 'new-session-where-cloud-home', selected: true,
                        }));
                    });
                    await vi.waitFor(() => {
                        expect(getConnectedAccountCatalogValue(scope, 'purposes')).toMatchObject({ status: 'ready', stale: false });
                        expect(storage.getState().profile.connectedAccountsV4).toEqual(connectedProfile.connectedAccountsV4);
                    });
                }
            }
            expect(requests).toEqual([]);

            if (sendsDraft) {
                const { deriveSessionRecordAssociationKeyV1 } = await import('@happier-dev/protocol/sessions/listing/recordHistory');
                await screen.pressByTestIdAsync('c11-close-model');
                await screen.pressByTestIdAsync('send-reopened-cloud-draft');
                await vi.waitFor(() => expect(starts, JSON.stringify(modalBoundary.alert.mock.calls)).toHaveLength(1));
                const input = starts[0]?.input as { initialInput?: { text: string }; recordAssociationKey?: string };
                expect(input.initialInput?.text).toBe('Check the release details');
                expect(input.recordAssociationKey).toBe(pinned ? deriveSessionRecordAssociationKeyV1({ accountId: scope.accountId, record }) : undefined);
                await screen.pressByTestIdAsync('send-reopened-cloud-draft');
                await vi.waitFor(() => expect(starts).toEqual([starts[0], starts[0]]));
                if (pinned) {
                    await screen.unmount();
                    await reopenDraft();
                    screen = await renderScreen(composer);
                    await screen.pressByTestIdAsync('send-reopened-cloud-draft');
                    await vi.waitFor(() => expect(starts).toEqual([starts[0], starts[0], starts[0]]));
                }
                return;
            }

            if (wizardSection || wizardFooter) {
                await screen.pressByTestIdAsync('c11-show-wizard');
                const triggerId = 'new-session-model-dropdown-trigger';
                if (wizardSection) {
                    const trigger = screen.findByTestId(triggerId);
                    if (trigger) await screen.pressByTestIdAsync(triggerId);
                } else {
                    expect(screen.findByTestId(triggerId)?.props.accessibilityState?.expanded).not.toBe(true);
                    expect(requests).toEqual([]);
                    await screen.pressByTestIdAsync('agent-input-agent-chip');
                }
                await vi.waitFor(() => expect(requests).toHaveLength(1));
                await act(async () => { reportPopoverContentLayout(screen.tree, { width: 420, height: 400 }); });
                await vi.waitFor(() => {
                    expect(requests).toHaveLength(1);
                    expect(screen.getTextContent()).toContain('Cursor hosted fixture model');
                });
                if (wizardSection) expect(screen.getTextContent()).toContain('Cursor hosted model 9');
                await flushHookEffects({ frames: 2, cycles: 4 });
                expect(requests).toHaveLength(1);
                return;
            }

            await screen.pressByTestIdAsync('c11-open-model');
            const modelKey = sessionModelSelectionKey({ agentTargetKey: targetKey, providerConnectionId: null, modelId: 'vendor-cloud-model' });
            if (onHome) {
                const homeInput = { homeCloud: { agentTarget, connectedServices: { v: 2, bindingsByServiceId: {
                    [buildQualifiedPluginContributionKey(service)]: { source: 'connected', selection: 'profile', profileId: accountId },
                } } } };
                // The Home's Cloud can't take a choice for one start: the row says so and opens nothing.
                expect(screen.findByTestId('c11-options')?.props.accessibilityHint).toBe('leveledSettings.start.cloud');
                await vi.waitFor(() => expect(requests, screen.getTextContent()).toEqual([homeInput]));
                expect(screen.findByTestId(`model-picker-overlay-option:${modelKey}`)).toBeNull();
                expect(screen.findByTestId('model-picker-overlay-probe-failure')).toBeNull();
                await screen.pressByTestIdAsync('c11-close-model');
                refusal = 'credential_unavailable';
                await screen.pressByTestIdAsync('c11-open-model');
                await vi.waitFor(() => expect(requests).toEqual([homeInput, homeInput]));
                await vi.waitFor(() => {
                    const retry = screen.findByTestId('model-picker-overlay-refresh');
                    expect(retry).not.toBeNull();
                    expect(retry?.props.disabled).not.toBe(true);
                    expect(screen.getTextContent()).toContain('credential_unavailable');
                });
                refusal = undefined;
                await screen.pressByTestIdAsync('model-picker-overlay-refresh');
                await vi.waitFor(() => expect(requests).toEqual([homeInput, homeInput, homeInput]));
            } else {
                await vi.waitFor(() => expect(requests).toEqual([expect.objectContaining({
                    probe: expect.objectContaining({ runtimeDescriptorV1: {
                        v: 1, agentId: qualifiedId, agent: { source: 'cloud' },
                    } }),
                })]));
            }
            await vi.waitFor(() => expect(screen.findByTestId(`model-picker-overlay-option:${modelKey}`)).not.toBeNull());
            await screen.pressByTestIdAsync(`model-picker-overlay-option:${modelKey}`);
            await vi.waitFor(() => expect(screen.findByTestId('c11-picked-model')?.props.accessibilityLabel).toBe('vendor-cloud-model'));
            if (onHome) {
                // The list on screen is still current: picking from it asks for nothing.
                await flushHookEffects({ frames: 2, cycles: 4 });
                expect(requests).toHaveLength(3);
                await screen.pressByTestIdAsync('c11-close-model');
                refusal = 'cloud_credential_missing';
                await screen.pressByTestIdAsync('c11-open-model');
                expect(screen.findByTestId(`model-picker-overlay-option:${modelKey}`)).toBeNull();
                await vi.waitFor(() => expect(requests).toHaveLength(4));
                expect(screen.findByTestId(`model-picker-overlay-option:${modelKey}`)).toBeNull();
            }
        } finally { await screen.unmount(); }
    });

    it('sends a listed Side Chat draft for its original record after reopening Sessions', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => coreHttp(new URL(url).pathname);
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('reopen-pinned-draft', { applyConnectionManager: true }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const pinned = { kind: 'happier.social/scheduled-post', id: 'release' };
        const active = { ...pinned, id: 'preview' };
        const path = '/release/worktree';
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { createPluginOpenSideChatHostApiHandler } = await import('@/components/plugins/surfaces/pluginOpenNewSessionHostApi');
        const { deriveSessionRecordAssociationKeyV1 } = await import('@happier-dev/protocol/sessions/listing/recordHistory');
        const { createAppShellAction } = await import('@/sync/ops/actions/appShellAction');
        const drafts = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { readNewSessionDraftProjectionFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        await arrangeProductionCreateBoundary({ activeServerId: homeAScopeId, targetServerId: homeAScopeId });
        const pluginId = 'happier.social';
        const contributionLocalId = 'social-posts-native';
        const openDraft = vi.fn<NonNullable<ReturnType<typeof import('../../sideChat/SideChatProvider').useSideChat>>['openDraft']>(() => true);
        const open = createPluginOpenSideChatHostApiHandler({
            pluginId, contributionLocalId, accountLifetime: captureActiveServerAccountScopeLifetime()!,
            isCurrent: () => true, readRecordRef: () => active,
            sideChat: { serverId: scope.serverId, open: async () => ({ status: 'applied' }), openDraft, toggleSwitcher() {} },
        });
        expect(await open({ version: 1, method: 'openSideChat', requestId: 'reopen-pinned-draft',
            surface: { pluginId, contributionId: contributionLocalId, surfaceId: 'social-posts',
                placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
            payload: { kind: 'seed', record: pinned, seed: { prompt: 'Check the release',
                placement: { kind: 'exactTarget', serverId: scope.serverId, machineId: 'machine-b', directory: path },
            } },
        })).toBeNull();
        const draftId = openDraft.mock.calls[0]?.[1].params?.draftId;
        if (typeof draftId !== 'string' || !draftId) throw new Error('Expected the original Side Chat draft');
        drafts.writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: { text: 'Check the release details' } });
        await drafts.flushSessionDraftLocally({ scope, address: { kind: 'newSession', draftId } });
        drafts.resetSessionDraftRepositoryForTests();
        expect(readNewSessionDraftProjectionFromRepository({ scope, draftId, listedOnly: true })?.draft.input)
            .toBe('Check the release details');

        const action = createAppShellAction();
        await expect(action({ actionId: 'session.draft.open', input: { draftId }, context: { surface: 'ui', serverId: scope.serverId } }))
            .resolves.toEqual({ status: 'opened', draftId });
        const route = routeBoundary.push.mock.calls.at(-1)?.[0] as { params: Record<string, string> };
        routeBoundary.params = route.params;
        const hook = await renderProductionCreateCaller({ activeServerId: scope.serverId, targetServerId: scope.serverId,
            draftId, currentRecord: { recordRef: active, recordScope: scope } });
        try {
            await act(async () => { await readProductionCreateAction(hook.getCurrent())(); });
            expect(sessionSpawnCalls()).toHaveLength(1);
            expect(sessionSpawnCalls()[0]?.input).toMatchObject({
                initialInput: { text: 'Check the release details' },
                recordAssociationKey: deriveSessionRecordAssociationKeyV1({ accountId: scope.accountId, record: pinned }),
            });
        } finally { await hook.unmount(); }
    });

    it.each(['New for a record', 'Action with a prompt', 'New without a record'] as const)(
        'keeps the record of an unsent Side Chat draft for a later Send (%s)', async opening => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = async url => coreHttp(new URL(url).pathname);
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('reopen-shell-draft', { applyConnectionManager: true }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const record = { kind: 'artifact', id: 'release-notes' };
        const active = { ...record, id: 'another-artifact' };
        const pinned = opening === 'New without a record' ? undefined : record;
        const draftId = pinned ? '00000000-0000-4000-8000-000000000952' : '00000000-0000-4000-8000-000000000953';
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { deriveSessionRecordAssociationKeyV1 } = await import('@happier-dev/protocol/sessions/listing/recordHistory');
        const { createAppShellAction } = await import('@/sync/ops/actions/appShellAction');
        const drafts = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { readNewSessionDraftProjectionFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { storage } = await import('@/sync/domains/state/storageStore');
        await arrangeProductionCreateBoundary({ activeServerId: homeAScopeId, targetServerId: homeAScopeId });
        const address = { kind: 'newSession' as const, draftId };
        const listed = (id = draftId) => readNewSessionDraftProjectionFromRepository({ scope, draftId: id, listedOnly: true })?.draft;
        let openedId = draftId;
        if (opening === 'Action with a prompt') {
            const { invokeSideChatAction, registerSideChatActionOwner } = await import('../../sideChat/sideChatActionOwner');
            const { createSideChatPresentation } = await import('../../sideChat/sideChatPresentation');
            const release = registerSideChatActionOwner({
                lifetime: captureActiveServerAccountScopeLifetime()!, isWindowPresented: () => true, close() {},
                presentation: createSideChatPresentation(scope.serverId, true),
                open: async () => ({ status: 'applied' }),
                openDraft: options => { openedId = options.draftId; return true; },
            });
            try {
                expect(await invokeSideChatAction('ui.side_chat.open', { fresh: true, serverId: scope.serverId, record, prompt: 'Check the release' },
                    { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId })).toEqual({ status: 'applied' });
            } finally { release(); }
        } else {
            const { SideChatDraft } = await import('../../sideChat/SideChatDraft');
            const { MultiTextInput } = await import('@/components/ui/forms/MultiTextInput');
            await act(async () => { storage.setState({ isSessionDraftsReady: true }); });
            const mount = () => renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
                <SideChatDraft scope={scope} recordPin={pinned} withdrawn={false} onCreated={() => {}} onComposerAgentChange={() => {}}
                    params={{ draftId, machineId: 'machine-b', path: '/release/worktree' }} />
            </InjectedAuthProvider>);
            const untouched = await mount();
            await vi.waitFor(() => expect(untouched.root.findAllByType(MultiTextInput)).toHaveLength(1));
            await untouched.unmount();
            expect(listed(), 'an untouched draft is not listed').toBeUndefined();
            const screen = await mount();
            await vi.waitFor(() => expect(screen.root.findAllByType(MultiTextInput)).toHaveLength(1));
            await act(async () => { screen.root.findByType(MultiTextInput).props.onChangeText('Check the release'); });
            await flushHookEffects({ frames: 2, cycles: 2 });
            await screen.unmount();
        }
        await drafts.flushSessionDraftLocally({ scope, address: { ...address, draftId: openedId } });
        drafts.resetSessionDraftRepositoryForTests();
        expect(listed(openedId)?.input).toBe('Check the release');

        const action = createAppShellAction();
        await expect(action({ actionId: 'session.draft.open', input: { draftId: openedId }, context: { surface: 'ui', serverId: scope.serverId } }))
            .resolves.toEqual({ status: 'opened', draftId: openedId });
        const route = routeBoundary.push.mock.calls.at(-1)?.[0] as { params: Record<string, string> };
        routeBoundary.params = { ...route.params, machineId: 'machine-b', path: '/release/worktree' };
        const hook = await renderProductionCreateCaller({ activeServerId: scope.serverId, targetServerId: scope.serverId,
            draftId: openedId, currentRecord: { recordRef: active, recordScope: scope } });
        try {
            await act(async () => { await readProductionCreateAction(hook.getCurrent())(); });
            expect(sessionSpawnCalls()).toHaveLength(1);
            const input = sessionSpawnCalls()[0]?.input as { initialInput?: { text: string }; recordAssociationKey?: string };
            expect(input.initialInput?.text).toBe('Check the release');
            expect(input.recordAssociationKey).toBe(pinned
                ? deriveSessionRecordAssociationKeyV1({ accountId: scope.accountId, record: pinned }) : undefined);
        } finally { await hook.unmount(); }
    });

    it('opens a stored draft after reload with its text in the first editor and appends a typed key once', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = async url => coreHttp(new URL(url).pathname);
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('reload-stored-draft', { applyConnectionManager: true }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = '00000000-0000-4000-8000-000000000951';
        const address = { kind: 'newSession' as const, draftId };
        const drafts = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { getSessionDraftDocumentField } = await import('@/sync/ops/sessionDrafts/sessionDraftDocumentFields');
        const storedText = () => getSessionDraftDocumentField(drafts.getSessionDraftSnapshot(scope, address)?.document ?? null,
            { kind: 'composer', field: 'text' })?.value;
        drafts.writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: { text: 'zxv' } });
        await drafts.flushSessionDraftLocally({ scope });
        // A page reload: the repository starts from what local storage holds.
        drafts.resetSessionDraftRepositoryForTests();
        expect(storedText()).toBe('zxv');
        // The docked entry names the draft and its Account (`NewSessionShellHostProvider.open`).
        routeBoundary.params = { draftId, draftOrigin: 'ordinary', draftServerId: homeAScopeId, draftAccountId: 'account-a' };
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { MultiTextInput } = await import('@/components/ui/forms/MultiTextInput');
        const { storage } = await import('@/sync/domains/state/storageStore');
        // The dock keeps New Session's modules loaded once the page has painted; a reload
        // mounts that loaded surface against a fresh repository and fresh scope resolution.
        let setOpen!: (open: boolean) => void;
        function Dock() {
            const [open, setOpenState] = React.useState(true);
            setOpen = setOpenState;
            return open ? <NewSessionScreen presentation="embedded" /> : null;
        }
        const shown: string[] = [];
        // Every commit, not every test tick: a transient empty editor lasts only until scope resolution settles.
        let sample = () => {};
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <React.Profiler id="dock" onRender={() => sample()}><Dock /></React.Profiler>
        </InjectedAuthProvider>);
        sample = () => { for (const composer of screen.root.findAllByType(AgentInput)) shown.push(composerText(composer)); };
        const settle = async () => {
            for (let turn = 0; turn < 40 && shown.at(-1) !== 'zxv'; turn += 1) {
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
                sample();
            }
        };
        try {
            await settle();
            expect(shown.at(-1)).toBe('zxv');
            await act(async () => { setOpen(false); });
            drafts.resetSessionDraftRepositoryForTests();
            shown.length = 0;
            // By the time a person opens New Session after a reload, Sync has hydrated the draft collection.
            act(() => {
                storage.setState({ isSessionDraftsReady: true });
                setOpen(true);
            });
            await settle();
            // Every editor the person could type into shows the stored draft, never an empty stand-in.
            expect(shown.filter(text => text !== 'zxv'), `stored 'zxv', editor showed ${JSON.stringify(shown)}`).toEqual([]);
            expect(shown.at(-1)).toBe('zxv');
            await act(async () => { screen.root.findByType(MultiTextInput).props.onChangeText('zxvz'); });
            await flushHookEffects({ frames: 2, cycles: 2 });
            expect(composerText(screen.root.findByType(AgentInput))).toBe('zxvz');
            expect(storedText()).toBe('zxvz');
        } finally { await screen.unmount(); }
    });

    it('does no New Session model work during closed Home Machine hydration and opens the editor inline', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = async url => coreHttp(new URL(url).pathname);
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('home-composer-demand', { applyConnectionManager: true }));
        const { storage } = await import('@/sync/domains/state/storage');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { NewSessionLaunchSurface } = await import('../components/NewSessionLaunchSurface');
        const navigation = { push: routeBoundary.push, replace: routeBoundary.replace, back: () => {} };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/', focused: true, isFocused: () => true, visible: true, navigation }}>
                <HubComposerSection suggestions="none" />
            </DestinationInstanceContext.Provider>
        </InjectedAuthProvider>);
        try {
            await flushHookEffects();
            const launchProps = () => screen.root.findAllByType(NewSessionLaunchSurface)[0]?.props;
            let previous = launchProps();
            const initialModels = Number(previous !== undefined);
            let publicationModels = 0;
            const stop = screen.subscribe(() => {
                const next = launchProps();
                if (next && next !== previous) publicationModels += 1;
                previous = next;
            });
            const machines = Array.from({ length: 492 }, (_, index) => createMachineFixture({ id: `cold-home-machine-${index}` }));
            try {
                for (let start = 0; start < machines.length; start += 100) {
                    await act(async () => storage.getState().applyMachines(machines.slice(start, start + 100), false, { sourceServerId: homeAScopeId }));
                }
            } finally { stop(); }
            expect(storage.getState().machineListByServerId[homeAScopeId]).toHaveLength(492);
            expect({ initialModels, publicationModels }).toEqual({ initialModels: 0, publicationModels: 0 });
            await act(async () => { screen.findByTestId('hub-composer.open')!.props.onFocus(); });
            await vi.waitFor(() => expect(screen.root.findAllByType(NewSessionLaunchSurface)).toHaveLength(1));
            expect(screen.findByTestId('hub-composer.open')).toBeNull();
            expect(routeBoundary.push).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    it.each(['unknown', 'prewarming', 'installing', 'setting up'] as const)('shows on Home the computer a draft left %s on reload', async state => {
        const { ManagedMachineReadSnapshotV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        let inventoryReads = 0;
        let pendingMachine: ReturnType<typeof ManagedMachineReadSnapshotV1Schema.parse> | undefined;
        const launch = { provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, name: 'Box', choices: {} };
        const content = { t: 'plain' as const, v: { v: 1 as const, name: launch.name, launch } };
        sessionHttpBoundary = async url => {
            const path = new URL(url).pathname;
            if (pendingMachine && state !== 'unknown' && path === managedMachineActionEndpointPathV1('machines.managed.list')) {
                inventoryReads += 1;
                return Response.json(ManagedMachineActionOutputSchemasV1['machines.managed.list'].parse({
                    machines: [{ machine: pendingMachine, presetContent: { content, recipientEnvelope: null } }],
                }));
            }
            return coreHttp(path);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('home-unfinished-start', { applyConnectionManager: true }));
        const { storage } = await import('@/sync/domains/state/storage');
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applySettingsLocal({ newSessionDraftEntryMode: 'resumePrevious' });
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = '00000000-0000-4000-8000-000000000942';
        const { captureSessionDraftLaunchCurrentness, flushSessionDraftLocally, writeNewSessionDraft, writeSessionDraftLocalSupplement } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const selection = { kind: 'preset' as const, homeId: homeA.serverIdentityId!, id: 'preset-a', revision: 1 };
        const { createManagedMachineSelectionDraft } = await import('@/sync/domains/state/newSessionManagedMachineDraft');
        pendingMachine = ManagedMachineReadSnapshotV1Schema.parse({
            id: 'half-installed', homeId: selection.homeId, custodianAccountId: 'account-a',
            preset: { id: selection.id, revision: selection.revision, contentEncryptionMode: 'plain' },
            allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            creationRequestId: 'earlier-send', homeCreation: { pending: true },
            ...(state === 'setting up' ? { enrolledMachineId: 'joining' } : {}),
        });
        const address = { kind: 'newSession', draftId } as const;
        writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: { text: 'Fix the build' } });
        writeSessionDraftLocalSupplement({ scope, address, patch: { newSessionLocalState: {
            targetServerId: homeAScopeId, managedMachineAcquisition: { requestId: 'earlier-send', selection, ...(state === 'unknown' ? { managedId: 'half-installed' } : {}) },
            managedMachineSelection: createManagedMachineSelectionDraft({ selection, archiveEffect: 'keep',
                presetOrigin: { id: selection.id, homeId: selection.homeId, revision: selection.revision, homeCreates: true },
                presetContentOverride: { content }, receipt: {
                launch,
                optionStatus: 'current', prerequisites: [],
                billing: { location: 'local', stoppedBilling: 'not-billed' }, retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] },
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } }),
        } } });
        const sent = state === 'installing' || state === 'setting up';
        if (sent) captureSessionDraftLaunchCurrentness({ scope, address, userAttemptId: 'earlier-send' });
        await flushSessionDraftLocally({ scope, address });
        rememberOrdinaryNewSessionDraftId(scope, draftId);
        const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const navigation = { push: routeBoundary.push, replace: routeBoundary.replace, back: () => {} };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/', focused: true, isFocused: () => true, visible: true, navigation }}>
                <HubComposerSection suggestions="none" />
            </DestinationInstanceContext.Provider>
        </InjectedAuthProvider>);
        try {
            // Nobody touched the composer.
            await vi.waitFor(() => expect(screen.findByTestId('hub-composer.open')).toBeNull());
            expect(composerText(screen.root.findByType(AgentInput))).toBe('Fix the build');
            if (state !== 'unknown') {
                await vi.waitFor(() => {
                    expect(inventoryReads).toBeGreaterThan(0);
                    expect(screen.findByTestId('new-session-managed-run')).toBeTruthy();
                });
                expect(screen.root.findByType(AgentInput).props.isSending).toBe(sent);
            }
        } finally { await screen.unmount(); }
    });

    it.each([
        { home: 'has its message', session: true, arrived: true },
        { home: 'has its message and the person wrote on', session: true, arrived: true, later: 'Written after Send' },
        { home: 'has its message and My Work is open without the composer', session: true, arrived: true, myWork: true },
        { home: 'has its message and My Work is open after a later edit', session: true, arrived: true, later: 'Written after Send', myWork: true },
        { home: 'adds the message while My Work is open', session: true, arrived: false, myWork: true, lateMessage: true },
        { home: 'has its Session without the message', session: true, arrived: false },
        { home: 'has no Session of it', session: false, arrived: false },
    ])('settles on Home after a reload what was sent to an existing computer, when the Home $home', async ({ session, arrived, later = '', myWork = false, lateMessage = false }) => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const row = createSessionMetadataHttpBoundary(() => ({ sent: createSessionFixture({ id: 'sent' }) }));
        const asked: string[] = [];
        let messageArrived = arrived;
        sessionHttpBoundary = async (url, init) => {
            const { pathname } = new URL(url);
            if (pathname === '/v2/sessions/lookup-by-tags') {
                asked.push(pathname);
                return Response.json({ sessions: session ? [(await (await row.handle(new URL('/v2/sessions/sent', url).href))!.json() as { session: unknown }).session] : [] });
            }
            if (pathname === '/v2/sessions/sent/pending') return Response.json({ pending: [] });
            const localId = /^\/v2\/sessions\/sent\/messages\/by-local-id\/([^/]+)$/.exec(pathname)?.[1];
            if (localId) {
                asked.push('message');
                return messageArrived ? Response.json({ message: { id: 'first', seq: 1, localId: decodeURIComponent(localId), messageRole: 'user', createdAt: 1, updatedAt: 1,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Fix the build' } } } } })
                    : Response.json({ error: 'Message not found' }, { status: 404 });
            }
            return coreHttp(pathname) ?? await row.handle(url, init) ?? null;
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(['home-sent', session, arrived, later ? 'edit' : 'sent', myWork ? 'work' : 'home', lateMessage ? 'late' : 'now'].join('-'), { applyConnectionManager: true }));
        const { storage } = await import('@/sync/domains/state/storage');
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applySettingsLocal({ newSessionDraftEntryMode: 'resumePrevious' });
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = '00000000-0000-4000-8000-000000000943';
        const { flushSessionDraftLocally, getSessionComposerDraftSnapshot, getSessionDraftSnapshot, writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { captureNewSessionDraftLaunchCurrentness } = await import('../modules/newSessionDraftLifecycle');
        writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: { text: 'Fix the build' } });
        captureNewSessionDraftLaunchCurrentness({ scope, draftId, launchUserAttemptId: 'sent-before-reload' });
        if (later) writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: { text: later } });
        const address = { kind: 'newSession' as const, draftId };
        await flushSessionDraftLocally({ scope, address });
        rememberOrdinaryNewSessionDraftId(scope, draftId);
        const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
        const { NewSessionDraftsSection } = await import('@/components/sessions/shell/NewSessionDraftsSection');
        const { NewSessionShellHostProvider } = await import('@/components/sessions/new/navigation/newSessionEntry');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const navigation = { push: routeBoundary.push, replace: routeBoundary.replace, back: () => {} };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/', focused: true, isFocused: () => true, visible: true, navigation }}>
                <NewSessionShellHostProvider>
                    {myWork ? <NewSessionDraftsSection /> : <HubComposerSection suggestions="none" />}
                </NewSessionShellHostProvider>
            </DestinationInstanceContext.Provider>
        </InjectedAuthProvider>);
        const opened = () => [...routeBoundary.replace.mock.calls, ...routeBoundary.push.mock.calls].filter(([path]) => String(path).includes('/session/'));
        const text = () => getSessionComposerDraftSnapshot(scope, address)?.composer.text.value ?? '';
        try {
            // Nobody touched the composer.
            await vi.waitFor(() => expect(asked).toContain(session ? 'message' : '/v2/sessions/lookup-by-tags'));
            if (lateMessage) {
                expect(text()).toBe('Fix the build');
                const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                messageArrived = true;
                await act(async () => publishHomeAccountChange(homeAScopeId, ['sent'], { changeKinds: ['session'] }));
            }
            if (messageArrived) {
                await vi.waitFor(() => expect(text()).toBe(later));
                await vi.waitFor(() => expect(getSessionDraftSnapshot(scope, address)?.localSupplement.launchUserAttemptId).toBeFalsy());
                if (myWork) expect(Boolean(screen.findByTestId(`session-draft-row:new-session:${draftId}`))).toBe(Boolean(later));
                // Newer text stays a draft; the chat of what was sent opens all the same.
                if (!myWork) await vi.waitFor(() => expect(opened()).toHaveLength(1));
                else expect(opened()).toEqual([]);
            } else {
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
                expect(text()).toBe('Fix the build');
                expect(composerText(screen.root.findByType(AgentInput))).toBe('Fix the build');
                expect(opened()).toEqual([]);
            }
            expect(sessionSpawnCalls()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('leaves opening the chat to the Send while a start on another Home has succeeded but not yet answered', async () => {
        const { createMachineFixture, createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { publishActionOperationObservation } = await import('@/sync/domains/actionOperations/actionOperationRuntime');
        const { ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
        const { projectSessionSpawnNewActionResultV1, SessionSpawnNewResultV1Schema } =
            await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1');
        const { storage } = await import('@/sync/domains/state/storage');
        const sessionId = 'started-on-home-b';
        const startAnswer = createDeferred<void>();
        const row = createSessionMetadataHttpBoundary(() => ({ [sessionId]: createSessionFixture({ id: sessionId }) }));
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        let started = false;
        sessionHttpBoundary = async (url, init) => {
            const { origin, pathname } = new URL(url);
            if (origin !== homeB?.serverUrl) return coreHttp(pathname);
            if (pathname === '/v2/sessions/lookup-by-tags') return Response.json({ sessions: started
                ? [(await (await row.handle(new URL(`/v2/sessions/${sessionId}`, url).href))!.json() as { session: unknown }).session] : [] });
            if (pathname === `/v2/sessions/${sessionId}/pending`) return Response.json({ pending: [] });
            const localId = new RegExp(`^/v2/sessions/${sessionId}/messages/by-local-id/([^/]+)$`).exec(pathname)?.[1];
            if (localId) return Response.json({ message: { id: 'first', seq: 1, localId: decodeURIComponent(localId), messageRole: 'user', createdAt: 1, updatedAt: 1,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Fix the build' } } } } });
            return pathname === `/v2/sessions/${sessionId}` ? await row.handle(url, init) : null;
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('start-elsewhere', { applyConnectionManager: true }));
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'group', activeTargetId: 'both',
            groups: [{ id: 'both', name: 'Both', serverIds: [homeAScopeId, homeBScopeId] }] });
        routeBoundary.params = {};
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        await storage.getState().activateSettingsScope(scope);
        storage.getState().applySettingsLocal({ newSessionDraftEntryMode: 'resumePrevious' });
        const { saveAuthoringMemoryProjection } = await import('@/sync/domains/state/authoringMemoryPersistence');
        const targetKey = 'agent:happier.agent.codex/codex';
        const remembered = { v: 1 as const, updatedAt: 1, ref: { agentTargetKey: targetKey,
            providerConnectionId: null, modelId: 'gpt-5.2-codex' } };
        saveAuthoringMemoryProjection({ serverId: homeBScopeId, accountId: 'account-b' }, {
            recentMachinePaths: [], lastUsedProfile: null,
            lastEngineSelectionsByScopeV1: { [`${homeBScopeId}:${targetKey}`]: {
                v: 1, modelSelection: remembered, updatedAt: 1,
            } },
        });
        const account = await captureLazyActionAccountContext(homeBScopeId);
        onTestFinished(account.dispose);
        const machine = createMachineFixture({ id: 'machine-b', activeAt: Date.now(), metadata: { host: 'home-b-machine', platform: 'linux',
            happyCliVersion: '0.0.0-test', happyHomeDir: '/workspace/.happy', homeDir: '/workspace' } });
        const starts: string[] = [];
        const borrowerModelAtStart: (string | null)[] = [];
        const boundary = await createSessionCreationActionHttpBoundary({
            account, machineId: machine.id, machine, tokenEpoch: 1,
            prepareSessionSpawnNewInput: createPrepareSessionSpawnInput({ token: homeBToken, sessionId: '', mode: 'plain', ctx: null },
                { serverId: homeB.serverIdentityId!, serverHttpBaseUrl: homeB.serverUrl }, {
                    spawnConnectedServicesList: (input, context) => listSpawnConnectedServicesForActions({ ...input, signal: context?.signal }),
                }),
            sessionSpawnNew: async ({ context, admittedInput }) => {
                borrowerModelAtStart.push(admittedInput.modelSelection?.ref.modelId ?? null);
                const requestId = context?.actionRequestId;
                if (!requestId) throw new Error('Expected the Send to name its request');
                starts.push(requestId);
                started = true;
                const result = SessionSpawnNewResultV1Schema.parse({ type: 'success', disposition: 'created', sessionId,
                    executionTarget: { serverId: homeBScopeId, machineId: machine.id },
                    organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'accepted', localId: 'first-turn' } });
                // The computer says the start succeeded; only then does its answer to the Send come back.
                publishActionOperationObservation({ serverId: homeBScopeId, machineId: machine.id, observation: 'available', snapshots: [
                    ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: `operation:${requestId}`, revision: 2,
                        actionId: 'session.spawn_new', state: 'succeeded', scope: { accountId: 'account-b', machineId: machine.id },
                        title: 'Create session', requestId, createdAt: 1, startedAt: 1, settledAt: 2, cancellation: 'supported',
                        result: projectSessionSpawnNewActionResultV1(result) })] });
                await startAnswer.promise;
                return result;
            },
        });
        sessionCreationHttpBoundaries.set(new URL(homeB.serverUrl).origin, boundary);
        const machines = [createHydratedPlainMachineFixture({ id: machine.id, accountId: 'account-b', machine: boundary.machineProjection })];
        machineHttpSnapshots.set(new URL(homeB.serverUrl).origin, machines);
        storage.getState().applyMachines(machines, true, { sourceServerId: homeBScopeId });
        const { flushSessionDraftLocally, getSessionComposerDraftSnapshot, writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const draftId = crypto.randomUUID();
        const address = { kind: 'newSession' as const, draftId };
        writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: { text: 'Fix the build' } });
        writeNewSessionDraftToRepository({ scope, draftId, draft: { ...readNewSessionDraftFromRepository({ scope, draftId })!,
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            agentType: 'codex',
            targetServerId: homeBScopeId, selectedMachineId: machine.id, selectedPath: '/workspace/project',
            executionTarget: { kind: 'machine', target: { serverId: homeBScopeId, machineId: machine.id } } } });
        await flushSessionDraftLocally({ scope, address });
        rememberOrdinaryNewSessionDraftId(scope, draftId);
        const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
        const { NewSessionShellHostProvider } = await import('@/components/sessions/new/navigation/newSessionEntry');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const navigation = { push: routeBoundary.push, replace: routeBoundary.replace, back: () => {} };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/', focused: true, isFocused: () => true, visible: true, navigation }}>
                <NewSessionShellHostProvider><HubComposerSection suggestions="none" /></NewSessionShellHostProvider>
            </DestinationInstanceContext.Provider>
        </InjectedAuthProvider>);
        const opened = () => [...routeBoundary.replace.mock.calls, ...routeBoundary.push.mock.calls].filter(([path]) => String(path).includes(`/session/${sessionId}`));
        const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
        try {
            await act(async () => { screen.findByTestId('hub-composer.open')?.props.onFocus(); });
            await vi.waitFor(() => {
                const composer = screen.root.findByType(AgentInput);
                expect(composerText(composer)).toBe('Fix the build');
                expect(screen.findHostByTestId('new-session-composer-send')?.props.accessibilityState?.disabled, composer.props.connectionStatus?.text).toBe(false);
            }, { timeout: 5000 });
            const shown = screen.root.findByType(AgentInput).props;
            expect(shown.modelMode).toBe('default');
            expect(storage.getState().settingsScope).toMatchObject({ serverId: homeAScopeId, accountId: 'account-a' });
            screen.pressByTestId('new-session-composer-send');
            await vi.waitFor(() => expect(starts, screen.root.findByType(AgentInput).props.connectionStatus?.text).toHaveLength(1), { timeout: 5000 });
            expect(borrowerModelAtStart).toEqual([null]);
            // The start's own follow-up, such as its attachments, still belongs to the Send: nothing else opens the chat first.
            await settle();
            expect(opened()).toHaveLength(0);
            startAnswer.resolve();
            await vi.waitFor(() => expect(opened()).not.toHaveLength(0));
            await settle();
            expect(opened()).toHaveLength(1);
            expect(starts).toHaveLength(1);
            expect(getSessionComposerDraftSnapshot(scope, address)?.composer.text.value ?? '').toBe('');
        } finally {
            startAnswer.resolve();
            await screen.unmount();
        }
    });

    it('keeps the Home composer mounted while a page covers its screen and back again', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = async url => coreHttp(new URL(url).pathname);
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('covered-composer', { applyConnectionManager: true }));
        const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
        const { NewSessionComposerCard } = await import('../components/NewSessionComposerCard');
        const navigation = { push: routeBoundary.push, replace: routeBoundary.replace, back: () => {} };
        // A covering page changes only native screen focus; the Home destination stays visible beneath it.
        const element = (screenFocused: boolean) => {
            screenFocusBoundary.focused = screenFocused;
            const screenNavigation = { isFocused: () => screenFocusBoundary.focused } as unknown as React.ContextType<typeof NavigationContext>;
            return <InjectedAuthProvider credentials={{ token: homeAToken }}>
                <NavigationContext.Provider value={screenNavigation}>
                    <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/', focused: true, isFocused: () => true, visible: true, navigation }}>
                        <HubComposerSection suggestions="tiles" />
                    </DestinationInstanceContext.Provider>
                </NavigationContext.Provider>
            </InjectedAuthProvider>;
        };
        const screen = await renderScreen(element(true));
        try {
            await act(async () => { screen.findByTestId('hub-composer.open')!.props.onFocus(); });
            await vi.waitFor(() => expect(screen.root.findAllByType(NewSessionComposerCard)).toHaveLength(1));
            const composer = screen.root.findByType(NewSessionComposerCard);
            let rebuilt = 0;
            for (let index = 0; index < 3; index += 1) {
                await screen.update(element(false));
                await screen.update(element(true));
                await flushHookEffects();
                const shown = screen.root.findAllByType(NewSessionComposerCard);
                expect(shown).toHaveLength(1);
                if (shown[0] !== composer) rebuilt += 1;
            }
            expect(rebuilt).toBe(0);
        } finally {
            screenFocusBoundary.focused = true;
            await screen.unmount();
        }
    });

    it('reads no Machine census when the Home composer regains focus; Machine changes arrive by push', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        let censusReads = 0;
        sessionHttpBoundary = async url => {
            const path = new URL(url).pathname;
            if (path === '/v1/machines') { censusReads += 1; return null; }
            return coreHttp(path);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('census-focus', { applyConnectionManager: true }));
        const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const navigation = { push: routeBoundary.push, replace: routeBoundary.replace, back: () => {} };
        // Native screen focus is the navigation boundary this file doubles: a return to Home is modelled by
        // the composer leaving and standing again, which runs its focus effects as a real return does.
        const element = (shown: boolean) => <InjectedAuthProvider credentials={{ token: homeAToken }}>
            <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/', focused: true, isFocused: () => true, visible: true, navigation }}>
                {shown ? <HubComposerSection suggestions="tiles" /> : null}
            </DestinationInstanceContext.Provider>
        </InjectedAuthProvider>;
        // Each return comes well after any staleness window: the clock is the only boundary moved.
        const realNow = Date.now.bind(Date);
        let offsetMs = 0;
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offsetMs);
        const screen = await renderScreen(element(true));
        try {
            await act(async () => { screen.findByTestId('hub-composer.open')!.props.onFocus(); });
            await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
            await flushHookEffects();
            const settled = censusReads;
            for (let index = 0; index < 3; index += 1) {
                offsetMs += 60_000;
                await screen.update(element(false));
                await screen.update(element(true));
                await act(async () => { screen.findByTestId('hub-composer.open')!.props.onFocus(); });
                await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
                await flushHookEffects();
                await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });
            }
            expect(censusReads - settled).toBe(0);
        } finally {
            clock.mockRestore();
            await screen.unmount();
        }
    });

    it.each(['disabled', 'waived', 'defaultApproved', 'defaultRejected', 'retargeted', 'pointerChanged', 'presetChanged', 'instructionsChanged', 'automaticPlacement', 'typedWhileReading', 'fileDropped'] as const)('routes the composer delete through the %s Action policy', async policy => {
        const { normalizeActionsSettingsV1} = await import('@happier-dev/protocol/actions/actionSettings');
        const { SessionDraftMutateRequestV2Schema, SessionDraftMutateResponseV2Schema } = await import('@happier-dev/protocol/drafts/sessionDraftsV2');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: true } } } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const draftId = '00000000-0000-4000-8000-000000000931';
        const address = { kind: 'newSession' as const, draftId };
        const replacementDraftId = '00000000-0000-4000-8000-000000000932';
        const heldDelete = createDeferred<void>();
        const heldRead = createDeferred<void>();
        const readStarted = createDeferred<void>();
        let holdRead = false;
        const holdDeletion = policy === 'retargeted' || policy === 'pointerChanged' || policy === 'presetChanged'
            || policy === 'instructionsChanged' || policy === 'automaticPlacement' || policy === 'fileDropped';
        const mutations: unknown[] = [];
        const records = new Map<string, import('@happier-dev/protocol/drafts/sessionDraftsV2').SessionDraftRecordV2>();
        sessionHttpBoundary = async (url, init) => {
            const path = new URL(url).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities,
                    serverIdentity: { serverIdentityId: profiles.getActiveServerSnapshot().serverId } } });
            if (path === '/v2/account/session-drafts/list') return Response.json({ items: [] });
            if (path === '/v2/account/session-drafts/read') {
                const { address: requestedAddress } = JSON.parse(String(init?.body));
                if (holdRead && requestedAddress.draftId === draftId) {
                    readStarted.resolve();
                    await heldRead.promise;
                }
                const record = records.get(requestedAddress.draftId);
                return Response.json(record ? { status: record.content === null ? 'deleted' : 'present', record } : { status: 'absent' });
            }
            if (path === '/v1/account/session-drafts/mutate' || path === '/v2/account/session-drafts/mutate') {
                const input = SessionDraftMutateRequestV2Schema.parse(JSON.parse(String(init?.body)));
                // A draft autosave and its later tombstone share this endpoint.
                // Preserve normal saves and hold only the deletion this case owns.
                if (input.content === null) {
                    mutations.push(input);
                    if (holdDeletion) await heldDelete.promise;
                }
                const result = SessionDraftMutateResponseV2Schema.parse({ status: 'updated', record: {
                    address: input.address, revision: input.expectedRevision === 'absent' ? 1 : input.expectedRevision + 1,
                    createdAt: 1, updatedAt: 2, content: input.content,
                } });
                if (result.status === 'updated' && result.record.address.kind === 'newSession') {
                    records.set(result.record.address.draftId, result.record);
                }
                return Response.json(result);
            }
            return coreHttp(path);
        };
        accountHttpSettings = { actionsSettingsV1: normalizeActionsSettingsV1(policy === 'disabled'
            ? { v: 1, actions: { 'session.draft.delete': { enabled: false } } }
            : policy === 'waived' || holdDeletion || policy === 'typedWhileReading' ? { v: 1, approvalWaivedSurfaces: { 'session.draft.delete': ['ui'] } }
                : { v: 1 }) };
        if (policy === 'fileDropped') {
            accountHttpSettings = { ...accountHttpSettings, experiments: true, featureToggles: { 'attachments.uploads': true } };
        }
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`composer-delete-${policy}`, { applyConnectionManager: true }));
        const { storage } = await import('@/sync/domains/state/storage');
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        if (policy === 'fileDropped') {
            storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'attachments.uploads': true } });
        }
        if (policy === 'automaticPlacement') {
            storage.getState().applySettingsLocal({ favoriteDirectories: ['/checkout/deletion'] });
        }
        routeBoundary.params = { draftId, draftOrigin: 'ordinary',
            ...(policy === 'automaticPlacement' ? { directory: '/checkout/deletion' } : {}),
        };
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { NewSessionDraftComposerActions } = await import('@/components/sessions/drafts/NewSessionDraftComposerActions');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { getSessionDraftSnapshot, writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const element = () => React.createElement(InjectedAuthProvider, { credentials: { token: homeAToken },
            children: React.createElement(NewSessionScreen, { presentation: 'embedded' }) });
        const { resolveNewSessionDraftAutoPersistDelayMs } = await import('./useNewSessionDraftAutoPersist');
        const delay = resolveNewSessionDraftAutoPersistDelayMs({ platformOS: 'web' });
        const scheduled = new Map<ReturnType<typeof setTimeout>, () => void>();
        const setClock = globalThis.setTimeout;
        const clearClock = globalThis.clearTimeout;
        const timer = policy === 'retargeted' || policy === 'presetChanged' || policy === 'automaticPlacement' ? vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) => {
            const handle = setClock(callback, ms, ...args);
            if (ms === delay) {
                clearClock(handle);
                scheduled.set(handle, () => callback(...args));
            }
            return handle;
        }) : undefined;
        const cancel = timer && vi.spyOn(globalThis, 'clearTimeout').mockImplementation(handle => {
            if (handle) scheduled.delete(handle as ReturnType<typeof setTimeout>);
            return clearClock(handle);
        });
        const screen = await renderScreen(element()).catch((error: unknown) => {
            timer?.mockRestore();
            cancel?.mockRestore();
            throw error;
        });
        try {
            modalBoundary.show.mockClear();
            await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
            const scope = { serverId: homeAScopeId, accountId: 'account-a' };
            let interactionSettingsPublications = 0;
            const stopSettingsCount = storage.subscribe((current, previous) => {
                if (current.settings !== previous.settings) {
                    interactionSettingsPublications++;
                }
            });
            const typePrompt = async (text: string) => {
                const editor = screen.findAllByTestId('new-session-composer-input').find(node =>
                    typeof node.props.onStateChange === 'function' && typeof node.props.onChangeText === 'function');
                if (!editor) throw new Error('Expected the mounted composer editor');
                await act(async () => {
                    editor.props.onChangeText(text);
                    editor.props.onStateChange({ text, selection: { start: text.length, end: text.length } });
                });
            };
            if (policy === 'automaticPlacement') await typePrompt('Keep exact composer scope');
            else await act(async () => { writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: { text: 'Keep exact composer scope' } }); });
            await vi.waitFor(() => expect(screen.findAllByType(NewSessionDraftComposerActions)).toHaveLength(1));
            stopSettingsCount();
            expect(interactionSettingsPublications).toBe(0);
            // The deletion transport contract requires a remote record. Local-only
            // drafts can disappear without a tombstone; a Settings echo is not a flush.
            await act(async () => { await saveForegroundDraft(scope, address); });
            expect(records.has(draftId)).toBe(true);
            if (policy === 'typedWhileReading') {
                holdRead = true;
                let deletion!: Promise<void>;
                await act(async () => { deletion = screen.findByType(NewSessionDraftComposerActions).props.onDelete(); });
                await readStarted.promise;
                await typePrompt('Typed while Home was reading');
                await act(async () => { heldRead.resolve(); await deletion; });
                expect(composerText(screen.root.findByType(AgentInput))).toBe('Typed while Home was reading');
                expect(records.get(draftId)?.content).not.toBeNull();
                expect(routeBoundary.replace).not.toHaveBeenCalled();
                return;
            }
            if (holdDeletion) {
                const pendingAutosaves = [...scheduled.values()];
                if (policy === 'retargeted' || policy === 'automaticPlacement') expect(pendingAutosaves.length).toBeGreaterThan(0);
                let deletion!: Promise<void>;
                await act(async () => { deletion = screen.findByType(NewSessionDraftComposerActions).props.onDelete(); });
                await vi.waitFor(() => expect(mutations).toMatchObject([{ address, content: null }]));
                if (policy === 'retargeted' || policy === 'automaticPlacement') {
                    // Simulate a callback already dispatched by the clock when Delete cancelled it.
                    expect(scheduled.size).toBe(0);
                    const beforeSave = getSessionDraftSnapshot(scope, address)?.document;
                    await act(async () => { for (const callback of pendingAutosaves) callback(); });
                    expect(getSessionDraftSnapshot(scope, address)?.document).toEqual(beforeSave);
                    expect(composerText(screen.root.findByType(AgentInput))).toBe('Keep exact composer scope');
                }
                if (policy === 'fileDropped') {
                    // The tray admits the drop through this callback without inserting an inline mention.
                    const composer = screen.root.findByType(AgentInput);
                    expect(composer.props.onAttachmentsAdded).toBeTypeOf('function');
                    await act(async () => {
                        composer.props.onAttachmentsAdded([new File(['keep this'], 'notes.txt', { type: 'text/plain' })]);
                    });
                    expect(composer.props.attachmentRowItems).toHaveLength(1);
                    await act(async () => { heldDelete.resolve(); await deletion; });
                    expect(screen.root.findByType(AgentInput).props.attachmentRowItems).toHaveLength(1);
                    expect(getSessionDraftSnapshot(scope, address)?.document).toBeDefined();
                    expect(routeBoundary.replace).not.toHaveBeenCalled();
                    await act(async () => { await saveForegroundDraft(scope, address); });
                    expect(records.get(draftId)?.content).not.toBeNull();
                    return;
                }
                if (policy === 'instructionsChanged') {
                    const { readNewSessionDraftFromRepository, writeNewSessionInstructionsToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
                    const instructionsDraft = { title: 'After Delete', markdown: 'Keep these Instructions.' };
                    await act(async () => { writeNewSessionInstructionsToRepository({ scope, draftId, instructionsDraft }); });
                    await act(async () => { heldDelete.resolve(); await deletion; });
                    expect(readNewSessionDraftFromRepository({ scope, draftId })?.instructionsDraft).toEqual(instructionsDraft);
                    expect(routeBoundary.replace).not.toHaveBeenCalled();
                    return;
                }
                if (policy === 'automaticPlacement') {
                    const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
                    expect(readNewSessionDraftFromRepository({ scope, draftId })?.selectedPath).toBe('/checkout/deletion');
                    await act(async () => { heldDelete.resolve(); await deletion; });
                    expect(records.get(draftId)?.content).toBeNull();
                    expect(getSessionDraftSnapshot(scope, address)).toBeNull();
                    return;
                }
                if (policy === 'presetChanged') {
                    const { writeNewSessionPresetToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
                    await act(async () => { writeNewSessionPresetToRepository({ scope, draftId, profileId: 'builtin:work' }); });
                    await act(async () => { heldDelete.resolve(); await deletion; });
                    expect(records.get(draftId)?.content).toMatchObject({
                        t: 'plain',
                        v: { document: {
                            target: { authoring: { profileId: { value: 'builtin:work' } } },
                            composer: { text: { value: 'Keep exact composer scope' } },
                        } },
                    });
                    expect(routeBoundary.replace).not.toHaveBeenCalled();
                    return;
                }
                await act(async () => {
                    rememberOrdinaryNewSessionDraftId(scope, replacementDraftId);
                    if (policy === 'retargeted') {
                        writeNewSessionDraft({ scope, draftId: replacementDraftId, materializationIntent: 'userEdit', patch: { text: 'Replacement composer' } });
                        routeBoundary.params = { draftId: replacementDraftId, draftOrigin: 'ordinary' };
                    }
                });
                if (policy === 'retargeted') {
                    await screen.update(element());
                    await vi.waitFor(() => expect(composerText(screen.root.findByType(AgentInput))).toBe('Replacement composer'));
                }
                await act(async () => { heldDelete.resolve(); await deletion; });
                expect(records.get(draftId)?.content).toBeNull();
                expect(readOrdinaryNewSessionDraftId(scope)).toBe(replacementDraftId);
                if (policy === 'retargeted') {
                    expect(routeBoundary.replace).not.toHaveBeenCalled();
                    expect(composerText(screen.root.findByType(AgentInput))).toBe('Replacement composer');
                } else expect(routeBoundary.replace).toHaveBeenCalledTimes(1);
                expect(getSessionDraftSnapshot(scope, address)).toBeNull();
                return;
            }
            if (policy === 'defaultApproved' || policy === 'defaultRejected') {
                let deletion!: Promise<void>;
                await act(async () => { deletion = screen.findByType(NewSessionDraftComposerActions).props.onDelete(); });
                const review = await readDraftDeletionReview();
                expect(mutations).toEqual([]);
                await act(async () => { review.onAnswer(policy === 'defaultApproved'); await deletion; });
            } else {
                await act(async () => { await screen.findByType(NewSessionDraftComposerActions).props.onDelete(); });
                expect(modalBoundary.show).not.toHaveBeenCalled();
            }
            if (policy === 'disabled' || policy === 'defaultRejected') {
                expect(getSessionDraftSnapshot(scope, address)).not.toBeNull();
                expect(mutations).toEqual([]);
                expect(routeBoundary.replace).not.toHaveBeenCalled();
            } else {
                expect(getSessionDraftSnapshot(scope, address)).toBeNull();
                expect(mutations).toMatchObject([{ address, content: null }]);
                expect(routeBoundary.replace).toHaveBeenCalledTimes(1);
            }
        } finally {
            timer?.mockRestore();
            cancel?.mockRestore();
            heldDelete.resolve();
            heldRead.resolve();
            await screen.unmount();
        }
    });

    async function primeMachinePoolsFeature(serverIds: readonly string[], enabled: boolean) {
        const { buildServerFeaturesResponse } = await import('@/hooks/server/serverFeaturesTestUtils');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const features = buildServerFeaturesResponse();
        const featuresWithPools = {
            ...features,
            features: {
                ...features.features,
                machines: { ...features.features.machines, pools: { enabled } },
            },
        };
        for (const serverId of serverIds) {
            primeServerFeaturesSnapshot({
                serverId,
                snapshot: { status: 'ready', features: featuresWithPools },
            });
        }
    }

    it.each([false, true])('uses the exact item draft placeholder on the full New Session screen (Wizard: %s)', async (useEnhancedSessionWizard) => {
        const { seedAndOpenNewSession } = await import('../newSessionSeedComposer');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => coreHttp(new URL(url).pathname);
        accountHttpSettings = { useEnhancedSessionWizard };
        const arranged = await arrangeFocusedHomeA('item-draft-placeholder', { applyConnectionManager: true });
        const scope = { serverId: arranged.homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        expect(seedAndOpenNewSession({
            scope,
            seed: { currentUiContext: { navigation: { area: 'sessions', screen: 'tab.sessions', title: 'Maple Studio' }, commands: [] } },
            createDraftId: () => draftId,
            isCurrent: () => true,
            navigateToNewSession: () => {},
        }).kind).toBe('opened');
        routeBoundary.params = { draftId };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: arranged.homeAToken }}>
            <NewSessionScreen presentation="screen" />
        </InjectedAuthProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByType(AgentInput).props.placeholder).toBe('newSession.seededInputPlaceholder'));
        } finally { await screen.unmount(); }
    });

    it('asks a new Side Chat about the item on screen, and generally where there is none', async () => {
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { SideChatDraft } = await import('../../sideChat/SideChatDraft');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => coreHttp(new URL(url).pathname);
        const arranged = await arrangeFocusedHomeA('side-chat-subject', { applyConnectionManager: true });
        const scope = { serverId: arranged.homeAScopeId, accountId: 'account-a' };
        function Item({ label }: Readonly<{ label: string | null }>) {
            const enrichment = React.useMemo(() => label === null ? null
                : { entity: { kind: 'workflow', label, reference: {} } }, [label]);
            usePublishCurrentUiContext(enrichment);
            return null;
        }
        const tree = (label: string | null) => <>
            <Item label={label} />
            <SideChatDraft scope={scope} onCreated={() => {}} onComposerAgentChange={() => {}} withdrawn={false} />
        </>;
        const screen = await renderMountedCurrentUiContext(tree('Release check'));
        try {
            await vi.waitFor(() => expect(screen.findByType(AgentInput).props.placeholder).toBe('newSession.seededInputPlaceholder'));
            await screen.update(tree(null));
            await vi.waitFor(() => expect(screen.findByType(AgentInput).props.placeholder).toBe('session.inputPlaceholder'));
        } finally { await screen.unmount(); }
    });

    it('fills the same Wizard draft when a person chooses a seeded intro suggestion', async () => {
        const { writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { NewSessionWizard } = await import('../components/NewSessionWizard');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => coreHttp(new URL(url).pathname);
        accountHttpSettings = { useEnhancedSessionWizard: true };
        const arranged = await arrangeFocusedHomeA('pet-draft-intro', { applyConnectionManager: true });
        const scope = { serverId: arranged.homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const suggestion = 'Make a sleepy fox';
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: '', selectedMachineId: null, selectedPath: null, selectedProfileId: null, selectedSecretId: null,
            agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 123,
            intro: { title: 'Create a pet', body: 'Describe a pet', scene: 'ideas', suggestions: [suggestion] },
        } });
        routeBoundary.params = { draftId };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: arranged.homeAToken }}>
            <NewSessionScreen presentation="screen" />
        </InjectedAuthProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByType(NewSessionWizard)).toBeTruthy());
            const suggestionId = `new-session.intro.suggestion:${suggestion}`;
            expect(screen.findByTestId(suggestionId)).not.toBeNull();
            await screen.pressByTestIdAsync(suggestionId);
            expect(composerText(screen.findByType(AgentInput))).toBe(suggestion);
            expect(sessionSpawnCalls()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('restores and persists an exact Gemini Provider model through the New Session screen', async () => {
        const { ASSET_PACK_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const { packAssetKey } = await import('@/components/store/catalog/resolveAssetPackPickerData');
        const { storage } = await import('@/sync/domains/state/storage');
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => {
            const path = new URL(url).pathname;
            return path === '/v1/machines' ? Response.json([]) : coreHttp(path);
        };
        accountHttpSettings = { useEnhancedSessionWizard: true };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('gemini-provider-restore', { applyConnectionManager: true }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        await act(async () => { await sync!.fetchArtifactsList(); });
        const { SessionModelSelectionV1Schema } = await import('@happier-dev/protocol/providers/selection/v1');
        const selection = SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 123, ref: {
            agentTargetKey: 'agent:happier.agent.gemini/gemini',
            providerConnectionId: 'pc_01J00000000000000000000000', modelId: 'gateway/only',
        } });
        const expression = { kind: 'pack_asset' as const, packId: 'wizard-pack', assetId: 'wizard-stamp', version: '1', label: 'wizardstamp' };
        storage.getState().applyArtifacts([{
            id: expression.packId, title: 'Wizard Pack', isDecrypted: true,
            rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Wizard Pack' },
            body: JSON.stringify({ kind: 'asset', version: expression.version, itemType: 'emoji', items: [{
                id: expression.assetId, label: expression.label, mediaType: 'image/png', contentBase64: 'cG5n',
            }] }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }]);
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { flushSessionDraft, resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: 'Use this gateway model', selectedMachineId: null, selectedPath: null,
            selectedProfileId: null, selectedSecretId: null, agentType: 'gemini',
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.gemini', localId: 'gemini' } },
            modelSelection: selection, permissionMode: 'default', acpSessionModeId: null, updatedAt: 123,
        } });
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { NewSessionWizard } = await import('../components/NewSessionWizard');
        routeBoundary.params = { draftId };
        const element = () => React.createElement(InjectedAuthProvider, { credentials: { token: homeAToken },
            children: React.createElement(NewSessionScreen, { presentation: 'screen' }) });
        const screen = await renderScreen(element());
        try {
            await vi.waitFor(() => expect(screen.findByType(NewSessionWizard).props.agent.modelSelection).toEqual(selection));
            expect(screen.findByType(NewSessionWizard).props.agent.modelMode).toBe('gateway/only');
            const text = 'Use this gateway model :wizardstam';
            const editor = screen.findAllByTestId('new-session-composer-input').find(node =>
                typeof node.props.onStateChange === 'function' && typeof node.props.onChangeText === 'function');
            if (!editor) throw new Error('Expected the mounted Wizard editor');
            await act(async () => {
                editor.props.onFocus?.();
                editor.props.onChangeText(text);
                editor.props.onStateChange({ text, selection: { start: text.length, end: text.length } });
            });
            const row = `agent-input-command-menu:list:command-menu-root:option:expression:pack:${packAssetKey(expression)}`;
            await flushHookEffects();
            expect(screen.findByTestId(row)).not.toBeNull();
            await screen.pressByTestIdAsync(row);
            await flushHookEffects();
            expect(screen.findByType(NewSessionWizard).props.footer.composerDocument?.attachments).toEqual([
                expect.objectContaining({ value: expression }),
            ]);
            await act(async () => { screen.findByType(NewSessionWizard).props.profiles.openProfileEdit({ profileId: 'profile-edit' }); });
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.modelSelection).toEqual(selection);
            await flushSessionDraft({ scope, address: { kind: 'newSession', draftId } });
        } finally { await screen.unmount(); }
        resetSessionDraftRepositoryForTests();
        const reopened = await renderScreen(element());
        try {
            await vi.waitFor(() => expect(reopened.findByType(NewSessionWizard).props.agent.modelSelection).toEqual(selection));
            expect(reopened.findByType(NewSessionWizard).props.agent.modelMode).toBe('gateway/only');
            expect(reopened.findByType(NewSessionWizard).props.footer.composerDocument?.attachments).toEqual([
                expect.objectContaining({ value: expression }),
            ]);
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.modelSelection).toEqual(selection);
        } finally { await reopened.unmount(); }
    });

    it.each(['native-model', 'device-agent'] as const)('keeps the displayed Agent with a loaded Automatic pool (%s)', async (scenario) => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { ACP_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
        const { AcpBackendDefinitionV1Schema } = await import('@happier-dev/protocol/acp/catalog/settingsV1');
        const { refreshAcpCatalog } = await import('@/sync/engine/settings/acpCatalogEngine');
        const { rememberLastUsedBackendSelection } = await import('@/sync/domains/state/newSessionTargetUiState');
        const definition = AcpBackendDefinitionV1Schema.parse({ id: 'row-review', name: 'row-review', title: 'Row review',
            launch: { kind: 'command', command: 'review', args: [] }, createdAt: 1, updatedAt: 1 });
        const configuredTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
            definitionId: definition.id } as const;
        const nativeModel = { v: 1 as const, updatedAt: 1, ref: {
            agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-5.2-codex',
        } };
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { SESSION_DRAFT_V2_ROUTE_LIST, SESSION_DRAFT_V2_ROUTE_MUTATE, SESSION_DRAFT_V2_ROUTE_READ,
            SessionDraftMutateRequestV2Schema, SessionDraftReadRequestV2Schema } = await import('@happier-dev/protocol/drafts/sessionDraftsV2');
        const { MultiProviderPoolV1Schema } = await import('@happier-dev/protocol/connect/multiProviderPoolV1');
        const { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
        const { PROFILE_ROWS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, ProfileRowsListResponseV1Schema } = await import('@happier-dev/protocol/profiles/profileRecordV1');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { refreshProfileCatalog } = await import('@/sync/engine/settings/profileCatalogEngine');
        const { createProfileCatalogHttpResponse } = await import('./newSessionScreenModelTestHelpers');
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'my-pool-preset',
            name: 'Pooled review', createdAt: 1, updatedAt: 23 });
        const pool = MultiProviderPoolV1Schema.parse({
            id: 'work', label: 'Work', models: [],
            legs: [
                { group: { service: { pluginId: 'happier.provider.openai', localId: 'openai' }, groupId: 'one' },
                    fallback: { agentTarget, modelId: 'gpt-5.2-codex' } },
                { group: { service: { pluginId: 'happier.provider.openai', localId: 'openai' }, groupId: 'two' } },
            ],
        });
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: true } } } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const rows = (path: string) => createProfileCatalogHttpResponse(path, { profiles: [preset], profileEnabledById: {} });
        const draftId = crypto.randomUUID();
        const address = { kind: 'newSession' as const, draftId };
        let savedDraft: import('@happier-dev/protocol/drafts/sessionDraftsV2').SessionDraftRecordV2 | undefined;
        sessionHttpBoundary = async (url, init) => {
            const { pathname } = new URL(url);
            if (pathname === ACP_CATALOG_ROWS_ROUTE_V1 && scenario === 'device-agent') return Response.json({
                status: 'present', revision: 3, content: { t: 'plain', v: { v: 1, definitions: [definition] } },
            });
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities, serverIdentity: { serverIdentityId: profiles.getActiveServerSnapshot().serverId } } });
            if (pathname === SESSION_DRAFT_V2_ROUTE_LIST) return Response.json({ items: savedDraft?.content ? [savedDraft] : [] });
            if (pathname === SESSION_DRAFT_V2_ROUTE_READ) {
                const { address: readAddress } = SessionDraftReadRequestV2Schema.parse(JSON.parse(String(init?.body)));
                const record = readAddress.kind === 'newSession' && readAddress.draftId === draftId ? savedDraft : undefined;
                return Response.json(record ? { status: record.content ? 'present' : 'deleted', record } : { status: 'absent' });
            }
            if (pathname === SESSION_DRAFT_V2_ROUTE_MUTATE) {
                const mutation = SessionDraftMutateRequestV2Schema.parse(JSON.parse(String(init?.body)));
                expect(mutation.address).toEqual(address);
                if (mutation.expectedRevision !== (savedDraft?.revision ?? 'absent')) {
                    return Response.json({ status: 'conflict', current: savedDraft ?? { status: 'absent' } });
                }
                savedDraft = { address, content: mutation.content, revision: (savedDraft?.revision ?? 0) + 1,
                    createdAt: 1, updatedAt: Date.now() };
                return Response.json({ status: 'updated', record: savedDraft });
            }
            if (pathname !== PROFILE_RECORD_READ_ROUTE_V1) return rows(pathname) ?? coreHttp(pathname);
            const listed = ProfileRowsListResponseV1Schema.parse(await rows(PROFILE_ROWS_ROUTE_V1)!.json());
            return Response.json({ row: { status: 'present', revision: 17, content: listed.rows[0]!.content }, transferControl: listed.transferControl });
        };
        accountHttpSettings = { useEnhancedSessionWizard: true, multiProviderPoolsV1: [pool], defaultMultiProviderPoolIdV1: pool.id };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`send43-${scenario}`, { applyConnectionManager: true }));
        await arrangeProductionCreateBoundary({
            activeServerId: homeAScopeId, targetServerId: homeAScopeId,
            operationProtocolCapabilities: { sessionStartProvenance: { protocolVersions: [1, 2] } },
        });
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        if (scenario === 'device-agent') await act(async () => refreshAcpCatalog(scope));
        rememberLastUsedBackendSelection(scope, { lastUsedAgent: scenario === 'native-model' ? 'codex' : 'customAcp',
            lastUsedBackendTarget: scenario === 'native-model' ? agentTarget : configuredTarget });
        await vi.waitFor(() => expect(storage.getState().settings.defaultMultiProviderPoolIdV1).toBe(pool.id));
        routeBoundary.params = { draftId, machineId: 'machine-b', directory: '/workspace/project', spawnServerId: scope.serverId,
            draftServerId: scope.serverId, draftAccountId: scope.accountId };
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'userEdit', draft: {
            input: 'Start a pooled review', selectedMachineId: 'machine-b', selectedPath: '/workspace/project',
            targetServerId: scope.serverId, selectedProfileId: preset.id, agentTarget: null,
            ...(scenario === 'native-model' ? { modelSelection: nativeModel } : {}),
            selectedSecretId: null, agentType: 'codex', permissionMode: 'default', acpSessionModeId: null,
            updatedAt: 1, entryIntent: 'session',
        } });
        await saveForegroundDraft(scope, address);
        await act(async () => refreshProfileCatalog(scope));
        socketBoundary.result = {
            type: 'success', disposition: 'created', sessionId: 'pool-preset-session',
            executionTarget: { serverId: scope.serverId, machineId: 'machine-b' },
            organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
        };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <NewSessionScreen presentation="screen" />
        </InjectedAuthProvider>);
        try {
            const send = 'new-session-composer-send';
            await vi.waitFor(() => expect(screen.findHostByTestId(send)?.props.accessibilityState?.disabled).toBe(false));
            const composer = screen.root.findByType(AgentInput);
            if (scenario === 'native-model') await act(async () => composer.props.onModelModeChange('gpt-5.2-codex'));
            const setup = screen.root.findAll(node => typeof node.props.profiles?.readStartSetup === 'function')[0]?.props.profiles.readStartSetup();
            const chip = composer.props.extraActionChips?.find((item: {key:string}) => item.key.includes('pool'));
            expect(chip?.collapsedOptionsPopover?.rootStep?.sections[0]?.options[0]?.subtitle).toBe(pool.label);
            if (scenario === 'device-agent') expect(setup).toMatchObject({ agent: 'Row review' });
            else expect(setup).toMatchObject({ model: 'gpt-5.2-codex' });
            await screen.pressByTestIdAsync(send);
            await vi.waitFor(() => expect(sessionSpawnCalls()).toHaveLength(1));
            const receiver = sessionCreationHttpBoundaries.get(new URL(homeA.serverUrl).origin);
            const remote = receiver?.requests[0]?.remote;
            const poolAtStart = remote?.invocation?.sessionCreationDefaults?.multiProviderPool?.id ?? null;
            expect(poolAtStart).toBeNull();
        } finally { await screen.unmount(); }
    });

    it.each([
        { computer: 'own', model: 'known', destination: 'account' },
        { computer: 'shared', model: 'known', destination: 'account' },
        { computer: 'own', model: 'unknown', destination: 'account' },
        { computer: 'shared', model: 'unknown', destination: 'account' },
        { computer: 'own', model: 'known', destination: 'pool' },
        { computer: 'shared', model: 'known', destination: 'pool' },
        { computer: 'own', model: 'unknown', destination: 'pool' },
        { computer: 'shared', model: 'unknown', destination: 'pool' },
        { computer: 'own', model: 'beside-account', destination: 'account' },
    ] as const)('starts with the picked native account and model ($computer computer, $model model, $destination)', async ({ computer, model, destination }) => {
        const keepsProviderModel = model === 'beside-account';
        const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
        const { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } = await import('@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1');
        const { buildServerFeaturesResponse } = await import('@/hooks/server/serverFeaturesTestUtils');
        const { ANTHROPIC_CONNECTED_ACCOUNT_SERVICE } = await import('@happier-dev/plugin-sdk/connected-accounts');
        const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
        const { writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { createConnectedPurposeCatalogHttpBoundary } = await import('@/dev/testkit/harness/connectedAccountCatalogBoundary');
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { ActionListSection } = await import('@/components/ui/lists/ActionListSection');
        const { AgentInput } = await import('@/components/sessions/agentInput/AgentInput');
        const { getConnectedServicesAuthActionChipPlacement } = await import('@/components/sessions/agentInput/definitions/agentInputActionChipPlacements');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { OverlayPortalHost, OverlayPortalProvider } = await import('@/components/ui/popover/OverlayPortal');
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
        const targetKey = buildBackendTargetKeyV2(agentTarget);
        const service = ANTHROPIC_CONNECTED_ACCOUNT_SERVICE;
        const serviceKey = buildQualifiedPluginContributionKey(service);
        const modelId = model === 'known' ? 'claude-opus-4-8' : 'provider-only-model';
        const accounts = [
            { ref: { service, accountId: 'saved-key' }, label: 'Anthropic team' },
            { ref: { service, accountId: 'chosen-key' }, label: 'Review account' },
        ] as const;
        const isPool = destination === 'pool';
        const destinationLabel = isPool ? 'Review pool' : accounts[1].label;
        const expectedBinding = isPool
            ? { source: 'connected', selection: 'group', groupId: 'review-pool' }
            : { source: 'connected', selection: 'profile', profileId: accounts[1].ref.accountId };
        const profile = AccountProfileSchema.parse({ id: 'account-a',
            connectedAccountsV4: accounts.map(({ ref, label }) => ({
                ref, revisionSemantics: 'revisioned', credentialRevision: `csr_${'a'.repeat(22)}`,
                status: 'connected', kind: 'token', authenticationModeId: 'api-key',
                configurationReady: true, configurationRevision: null, displayName: label, providerIdentity: {}, expiresAt: null,
            })),
            connectedAccountGroupsV4: isPool ? [{
                v: 1, ref: { service, groupId: 'review-pool' }, incarnation: 'review-pool:1',
                displayName: destinationLabel, policy: {}, activeConnectedAccountId: accounts[1].ref.accountId,
                generation: 1, runtimeStateRevision: 1, state: { status: 'ready' }, createdAt: 0, updatedAt: 0,
                members: accounts.map(({ ref }) => ({
                    v: 1, connectedAccountId: ref.accountId, priority: 0, enabled: true, state: {}, createdAt: 0, updatedAt: 0,
                })),
            }] : [],
        });
        const purposes = createConnectedPurposeCatalogHttpBoundary({ initialValue: {
            v: 1, bindings: [{ purpose: { consumer: agentTarget.identity, purpose: 'model_upstream_api_key' },
                target: { kind: 'account', account: accounts[0].ref } }],
        } });
        const connectionId = 'pc_anthropic_team';
        const providerModelName = 'Saved Provider model';
        const { createExperimentalProviderModelProjectionFixture } = await import('@/dev/testkit/harness/providerSettingsHarness');
        const projection = createExperimentalProviderModelProjectionFixture({
            agentTargetKey: targetKey, modelId, modelName: providerModelName, connectionId,
        });
        socketBoundary.providerProjection = { ...projection, groups: projection.groups.map(group => ({
            ...group, connectionName: 'Anthropic team', providerName: 'Anthropic', connectionRole: 'named',
            connectionDisplayNameMode: 'custom', suppressedConnectedServiceIds: keepsProviderModel ? [] : [serviceKey],
        })) };
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const computerOwner = computer === 'shared' ? { accountId: 'colleague', displayName: 'Colleague' } : undefined;
        const authorizations: unknown[] = [];
        const { ExternalActionExecutionAuthorizationRequestV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
        sessionHttpBoundary = async (url, init) => {
            const target = new URL(url);
            const path = target.pathname;
            if (path === '/v1/account/entity-rows/connected-metadata/presentation') return Response.json({
                status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: accounts.map(({ ref, label }) =>
                    ({ v: 1, subject: { kind: 'account', account: ref }, label })) } },
            });
            if (path === '/v1/account/entity-rows/connected-metadata/acknowledgements') return Response.json({
                status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } },
            });
            if (path === '/v1/account/profile') return Response.json(profile);
            if (computerOwner && path === '/v1/actions/session.spawn_new/execution-authorization') {
                const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (envelope.v === 1) authorizations.push(envelope.input);
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                const features = buildServerFeaturesResponse();
                features.features.connectedServices.accountGroups.enabled = true;
                return Response.json({ ...features, features: { ...features.features, providers: { enabled: true } },
                    capabilities: { ...features.capabilities,
                        serverIdentity: { serverIdentityId: profiles.resolveUniqueServerProfileByUrl(target.origin)?.serverIdentityId ?? null },
                        accountStoredContentCompatibility: {
                            v: 1,
                            minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                            currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                            declarationTransport: 'http-header-and-socket-auth-v1',
                        },
                    } });
            }
            if (computerOwner) {
                const machineResponse = await sessionCreationHttpBoundaries.get(target.origin)?.handle(target, init);
                if (machineResponse) return machineResponse;
            }
            return await purposes.handle(url, init) ?? coreHttp(path);
        };
        accountHttpSettings = {
            useEnhancedSessionWizard: false,
            providerDefaultModelSelectionsByAgentTargetKeyV1: {
                [targetKey]: { v: 1, updatedAt: 1, ref: { agentTargetKey: targetKey, providerConnectionId: connectionId, modelId } },
            },
        };
        const arranged = await arrangeFocusedHomeA(`runs-through-${computer}-${model}-${destination}`, { applyConnectionManager: true });
        const scope = { serverId: arranged.homeAScopeId, accountId: 'account-a' };
        await waitForReceivedAccountSettings();
        await arrangeProductionCreateBoundary({
            activeServerId: scope.serverId, targetServerId: scope.serverId, computerOwner, useOpeningSettingsScope: true,
        });
        await purposes.hydrate(scope);
        if (computerOwner) {
            const machine = storage.getState().machines['machine-b'];
            expect(machine?.access).toMatchObject({ custodian: computerOwner });
        }
        await vi.waitFor(() => expect(storage.getState().profile.connectedAccountsV4).toEqual(profile.connectedAccountsV4));
        expect(storage.getState().settings.providerDefaultModelSelectionsByAgentTargetKeyV1[targetKey]?.ref.modelId).toBe(modelId);
        const placement = getConnectedServicesAuthActionChipPlacement();
        storage.getState().applyLocalSettings({
            navigationSurfacePlacementsV1: { composer: { orderedIds: [], placements: { [placement.id]: 'overflow' } } },
        }, { persist: false });
        const draftId = crypto.randomUUID();
        routeBoundary.params = { draftId, machineId: 'machine-b', directory: '/workspace/project', spawnServerId: scope.serverId,
            draftServerId: scope.serverId, draftAccountId: scope.accountId };
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: 'Review the project', selectedMachineId: 'machine-b', selectedPath: '/workspace/project',
            targetServerId: scope.serverId, selectedProfileId: null, selectedSecretId: null, agentType: 'claude',
            agentTarget, permissionMode: 'safe-yolo', acpSessionModeId: null, updatedAt: 1, entryIntent: 'session',
            ...(model === 'known' ? { sessionConfigOptionOverrides: {
                v: 1, updatedAt: 1, overrides: { reasoning_effort: { value: 'medium', updatedAt: 1 } },
            } } : {}),
        } });
        socketBoundary.result = {
            type: 'success', disposition: 'created', sessionId: 'picked-account-session',
            executionTarget: { serverId: scope.serverId, machineId: 'machine-b' },
            organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
        };

        onTestFinished(withPopoverWebGlobals());
        const screen = await renderScreen(<OverlayPortalProvider>
            <InjectedAuthProvider credentials={{ token: arranged.homeAToken }}>
                <NewSessionScreen presentation="screen" />
            </InjectedAuthProvider>
            <OverlayPortalHost />
        </OverlayPortalProvider>, {
            createNodeMock: () => ({
                offsetTop: 0, offsetHeight: 44,
                measureInWindow: (measure: (x: number, y: number, width: number, height: number) => void) => measure(80, 120, 44, 44),
                getBoundingClientRect: () => ({ x: 80, y: 120, left: 80, top: 120, width: 44, right: 124, bottom: 164 }),
                focus() {}, blur() {}, addEventListener() {}, removeEventListener() {},
                ownerDocument: { addEventListener() {}, removeEventListener() {} },
            }),
        });
        const plus = 'agent-input-action-menu-button';
        const menu = 'agent-input-action-menu-overlay';
        const chipId = 'new-session-connected-services-auth';
        const route = () => screen.findAllByType(ActionListSection)
            .flatMap(section => section.props.actions as React.ComponentProps<typeof ActionListSection>['actions'])
            .find(action => action?.id === chipId);
        const readSource = () => route()?.value ?? screen.findByType(AgentInput)?.props.extraActionChips
            ?.find((chip: { key: string }) => chip.key === chipId)?.collapsedContentPopover?.fieldValue
            ?? screen.findHostByTestId(`${chipId}-chip`)?.props.accessibilityLabel;
        const picker = 'new-session.connected-services.selection-list:new-session-connected-services-root';
        const option = `connected-service:${encodeURIComponent(serviceKey)}:${isPool ? 'group:review-pool' : 'profile:chosen-key'}`;
        const row = `${picker}:option:${option}`;
        const send = 'new-session-composer-send';
        const readEngineChip = () => screen.findHostByTestId('agent-input-agent-chip')?.props.accessibilityLabel;
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId(send)?.props.accessibilityState?.disabled).toBe(false));
            await screen.pressByTestIdAsync(plus);
            await act(async () => { reportPopoverContentLayout(screen.tree, { width: 420, height: 400 }); });
            const initialSource = readSource();
            const initialModel = readEngineChip();
            const action = route();
            if (action?.onPress) await act(async () => { action.onPress?.(); });
            else await screen.pressByTestIdAsync(`${chipId}-chip`);
            await act(async () => { reportPopoverContentLayout(screen.tree, { width: 420, height: 400 }); });
            await vi.waitFor(() => expect(screen.findHostByTestId(row)).not.toBeNull());
            expect(screen.findHostByTestId(row)?.props.accessibilityState?.disabled).not.toBe(true);
            await screen.pressByTestIdAsync(row);
            if (!screen.findByTestId(menu)) {
                await screen.pressByTestIdAsync(plus);
                await act(async () => { reportPopoverContentLayout(screen.tree, { width: 420, height: 400 }); });
            }
            const source = readSource();
            const modelBeforeSend = readEngineChip();
            await screen.pressByTestIdAsync(send);
            const submitted = () => computerOwner ? authorizations : sessionSpawnCalls().map(call => call.input);
            await vi.waitFor(() => expect(submitted()).toHaveLength(1));
            expect(initialSource).toContain('Anthropic team');
            expect([providerModelName, modelId]).toContain(initialModel);
            const input = submitted()[0];
            expect(input).toMatchObject({
                connectedServices: { bindingsByServiceId: { [serviceKey]: expectedBinding } },
                permissionMode: 'safe-yolo',
                ...(model === 'known' ? {
                    modelSelection: { ref: { agentTargetKey: targetKey, providerConnectionId: null, modelId } },
                    configuration: { model: { value: modelId }, options: { reasoning_effort: { value: 'medium' } } },
                } : {}),
            });
            if (model === 'unknown') {
                expect(input).toEqual(expect.not.objectContaining({ modelSelection: expect.anything() }));
                expect(input).toMatchObject({ configuration: { model: { value: null, selectionSource: 'explicit' } } });
            }
            if (keepsProviderModel) {
                expect(input).toMatchObject({ modelSelection: { ref: { agentTargetKey: targetKey, providerConnectionId: connectionId, modelId } } });
                expect(modelBeforeSend).toBe(initialModel);
                return;
            }
            expect(source).toContain(destinationLabel);
            if (model === 'known') expect(modelBeforeSend).toContain('Opus 4.8');
            else expect(modelBeforeSend).toBe('claude');
            expect(modelBeforeSend).not.toContain(providerModelName);
        } finally { await screen.unmount(); }
    });

    it('opens the compact Wizard folder picker on demand and keeps the existing draft after selection', async () => {
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { OverlayPortalHost, OverlayPortalProvider } = await import('@/components/ui/popover/OverlayPortal');
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => coreHttp(new URL(url).pathname);
        const folder = '/home/work';
        accountHttpSettings = {
            useEnhancedSessionWizard: true,
            newSessionWizardSectionPresentationV1: { paths: 'dropdown' },
            favoriteDirectories: [folder],
        };
        const arranged = await arrangeFocusedHomeA('wizard-folder-picker', { applyConnectionManager: true });
        const scope = { serverId: arranged.homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const text = 'Keep this draft when I change folders';
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: text, selectedMachineId: null, selectedPath: '/home/previous', selectedProfileId: null, selectedSecretId: null,
            agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 123,
        } });
        routeBoundary.params = { draftId };
        const restorePopoverGlobals = withPopoverWebGlobals();
        onTestFinished(restorePopoverGlobals);
        const screen = await renderScreen(<OverlayPortalProvider>
            <InjectedAuthProvider credentials={{ token: arranged.homeAToken }}>
                <NewSessionScreen presentation="screen" />
            </InjectedAuthProvider>
            <OverlayPortalHost />
        </OverlayPortalProvider>, {
            createNodeMock: () => ({
                offsetTop: 0, offsetHeight: 44,
                measureInWindow: (measure: (x: number, y: number, width: number, height: number) => void) => measure(80, 120, 44, 44),
                getBoundingClientRect: () => ({ x: 80, y: 120, left: 80, top: 120, width: 44, height: 44, right: 124, bottom: 164 }),
                focus: () => {}, blur: () => {}, addEventListener: () => {}, removeEventListener: () => {},
                ownerDocument: { addEventListener: () => {}, removeEventListener: () => {} },
            }),
        });
        const trigger = 'new-session-folder-dropdown-trigger';
        const option = `path-selection-list:path-root:option:favorite:${folder}`;
        try {
            await vi.waitFor(() => expect(screen.findByTestId(trigger)).not.toBeNull());
            expect(screen.findByTestId(option)).toBeNull();
            await screen.pressByTestIdAsync(trigger);
            await act(async () => { reportPopoverContentLayout(screen.tree, { width: 420, height: 400 }); });
            await vi.waitFor(() => expect(screen.findByTestId(option)).not.toBeNull());
            await screen.pressByTestIdAsync(option);
            await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({
                selectedPath: folder, input: text,
            }));
            expect(composerText(screen.findByType(AgentInput))).toBe(text);
            expect(sessionSpawnCalls()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('reopens an exact Side Chat draft with the rich expression staged by its mounted composer', async () => {
        const { ASSET_PACK_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const { packAssetKey } = await import('@/components/store/catalog/resolveAssetPackPickerData');
        const { storage } = await import('@/sync/domains/state/storage');
        const { flushSessionDraft, resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { SideChatDraft } = await import('../../sideChat/SideChatDraft');
        const { NewSessionComposerCard } = await import('../components/NewSessionComposerCard');
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => {
            const path = new URL(url).pathname;
            return path === '/v1/machines' ? Response.json([]) : coreHttp(path);
        };
        const arranged = await arrangeFocusedHomeA('side-chat-expression-reopen', { applyConnectionManager: true });
        await act(async () => { await sync!.fetchArtifactsList(); });
        const scope = { serverId: arranged.homeAScopeId, accountId: 'account-a' };
        const draftId = '00000000-0000-4000-8000-000000000959';
        const expression = { kind: 'pack_asset' as const, packId: 'side-chat-pack', assetId: 'side-chat-stamp', version: '1', label: 'sidechatstamp' };
        storage.getState().applyArtifacts([{
            id: expression.packId, title: 'Side Chat Pack', isDecrypted: true,
            rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Side Chat Pack' },
            body: JSON.stringify({ kind: 'asset', version: expression.version, itemType: 'emoji', items: [{
                id: expression.assetId, label: expression.label, mediaType: 'image/png', contentBase64: 'cG5n',
            }] }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }]);
        const element = () => <InjectedAuthProvider credentials={arranged.credentials}>
            <SideChatDraft scope={scope} params={{ draftId }}
                onCreated={() => {}} onComposerAgentChange={() => {}} withdrawn={false} />
        </InjectedAuthProvider>;
        const screen = await renderScreen(element());
        try {
            await vi.waitFor(() => expect(screen.root.findAllByType(NewSessionComposerCard)).toHaveLength(1));
            const text = 'Ask from Side Chat :sidechatstam';
            const editor = screen.findAllByTestId('new-session-composer-input').find(node =>
                typeof node.props.onStateChange === 'function' && typeof node.props.onChangeText === 'function');
            if (!editor) throw new Error('Expected the mounted Side Chat editor');
            await act(async () => {
                editor.props.onFocus?.();
                editor.props.onChangeText(text);
                editor.props.onStateChange({ text, selection: { start: text.length, end: text.length } });
            });
            const row = `agent-input-command-menu:list:command-menu-root:option:expression:pack:${packAssetKey(expression)}`;
            await flushHookEffects();
            expect(screen.findByTestId(row)).not.toBeNull();
            await screen.pressByTestIdAsync(row);
            await flushHookEffects();
            expect(screen.findByType(NewSessionComposerCard).props.panelProps.composerDocument?.attachments).toEqual([
                expect.objectContaining({ value: expression }),
            ]);
            await flushSessionDraft({ scope, address: { kind: 'newSession', draftId } });
        } finally { await screen.unmount(); }
        resetSessionDraftRepositoryForTests();
        const reopened = await renderScreen(element());
        try {
            await vi.waitFor(() => expect(reopened.findByType(NewSessionComposerCard).props.panelProps.composerDocument?.attachments).toEqual([
                expect.objectContaining({ value: expression }),
            ]));
        } finally { await reopened.unmount(); }
    });

    it('changes the authoring model when an existing surface reopens a different Bot draft', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => {
            const path = new URL(url).pathname;
            return path === '/v1/machines' ? Response.json([]) : coreHttp(path);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('reopen-bot-identity', { applyConnectionManager: true }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const firstId = '00000000-0000-4000-8000-000000000931';
        const botId = '00000000-0000-4000-8000-000000000932';
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const baseDraft = { selectedMachineId: null, selectedPath: null, selectedProfileId: null, selectedSecretId: null,
            agentType: 'codex' as const, permissionMode: 'default' as const, acpSessionModeId: null, updatedAt: 1 };
        writeNewSessionDraftToRepository({ scope, draftId: firstId, materializationIntent: 'seeded', draft: { ...baseDraft, input: 'An ordinary question' } });
        writeNewSessionDraftToRepository({ scope, draftId: botId, materializationIntent: 'seeded', draft: { ...baseDraft,
            input: 'Look after releases', sessionName: 'Release captain', initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true } } });
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { NewBotDraftHeader } = await import('@/components/sessions/bots/NewBotDraftHeader');
        routeBoundary.params = { draftId: firstId };
        const element = () => React.createElement(InjectedAuthProvider, { credentials: { token: homeAToken },
            children: React.createElement(NewSessionScreen, { presentation: 'screen' }) });
        const screen = await renderScreen(element());
        try {
            await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
            expect(composerText(screen.root.findByType(AgentInput))).toBe('An ordinary question');
            expect(screen.findAllByType(NewBotDraftHeader)).toHaveLength(0);
            routeBoundary.params = { draftId: botId };
            await screen.update(element());
            await vi.waitFor(() => expect(composerText(screen.root.findByType(AgentInput))).toBe('Look after releases'));
            expect(screen.root.findAllByType(AgentInput)).toHaveLength(1);
            expect(screen.findByType(NewBotDraftHeader).props.botCreation.nameStore.getPrompt()).toBe('Release captain');
            await act(async () => { screen.root.findByType(AgentInput).props.onChangeText('Keep the release notes current'); });
            expect(readNewSessionDraftFromRepository({ scope, draftId: botId })?.input).toBe('Keep the release notes current');
            expect(readNewSessionDraftFromRepository({ scope, draftId: firstId })?.input).toBe('An ordinary question');
        } finally { await screen.unmount(); }
    });

    it('shows a Bot draft opened in the embedded composer under its own name, face and picker', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = url => {
            const path = new URL(url).pathname;
            return path === '/v1/machines' ? Response.json([]) : coreHttp(path);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('embedded-bot-identity', { applyConnectionManager: true }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const botId = '00000000-0000-4000-8000-000000000933';
        const { writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        writeNewSessionDraftToRepository({ scope, draftId: botId, materializationIntent: 'seeded', draft: { selectedMachineId: null, selectedPath: null,
            selectedProfileId: null, selectedSecretId: null, agentType: 'codex' as const, permissionMode: 'default' as const, acpSessionModeId: null, updatedAt: 1,
            input: 'Look after releases', sessionName: 'Release captain',
            initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true, botFace: { seed: 'embedded-bot-seed' } } } });
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { NewBotDraftHeader } = await import('@/components/sessions/bots/NewBotDraftHeader');
        const { NewSessionEmbeddedHostProvider } = await import('../navigation/newSessionHost');
        const { useNewSessionEmbeddedHostState } = await import('../navigation/useNewSessionEmbeddedHostState');
        // The docked composer is the real New bot entry (Bots → New bot): it opens the Bot draft in its embedded host.
        function EmbeddedBotDraft() {
            const { host, replaceParams } = useNewSessionEmbeddedHostState();
            React.useEffect(() => { replaceParams({ draftId: botId }); }, [replaceParams]);
            return <NewSessionEmbeddedHostProvider host={host}><NewSessionScreen presentation="embedded" /></NewSessionEmbeddedHostProvider>;
        }
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}><EmbeddedBotDraft /></InjectedAuthProvider>);
        try {
            await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput)).toHaveLength(1));
            await vi.waitFor(() => expect(screen.findAllByType(NewBotDraftHeader)).toHaveLength(1));
            expect(screen.findByType(NewBotDraftHeader).props.botCreation.nameStore.getPrompt()).toBe('Release captain');
            expect(screen.findByType(NewBotDraftHeader).props.botCreation.face?.seed).toBe('embedded-bot-seed');
        } finally { await screen.unmount(); }
    });

    it('exposes a leaf-local Bot name editor that persists edits and reopens an automatic empty title', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        routeBoundary.params = {};
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: '', sessionName: 'First title', initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true },
            selectedMachineId: null, selectedPath: null, selectedProfileId: null, selectedSecretId: null,
            agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
        } });
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        try {
            const editor = hook.getCurrent().botCreation;
            expect(editor?.nameStore.getPrompt()).toBe('First title');
            if (!editor) throw new Error('Expected Bot creation editor model');
            socketBoundary.emits.mockClear();
            await act(async () => { editor.onSessionNameChange('Second title'); });
            expect(editor.nameStore.getPrompt()).toBe('Second title');
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.sessionName).toBe('Second title');
            await act(async () => { editor.onSessionNameChange(''); });
            expect(editor.nameStore.getPrompt()).toBe('');
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.sessionName).toBe('');
            expect(socketBoundary.emits).not.toHaveBeenCalled();
        } finally { await hook.unmount(); }
        resetSessionDraftRepositoryForTests();
        const reopened = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        try {
            expect(reopened.getCurrent().botCreation?.nameStore.getPrompt()).toBe('');
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({
                sessionName: '', initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true },
            });
        } finally { await reopened.unmount(); }
    });

    it('offers Instructions creation before the first Bot input and opens its selected document in the existing editor', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        routeBoundary.params = {};
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: '', sessionName: 'Caretaker', initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true },
            selectedMachineId: null, selectedPath: null, selectedProfileId: null, selectedSecretId: null,
            agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
        } });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => scope.accountId, encryptionMode: 'plain' });
        artifactHttpBoundary = (url, init) => {
            const requestUrl = new URL(url);
            return requestUrl.origin === new URL(homeA.serverUrl).origin
                ? artifacts.handle(`${requestUrl.pathname}${requestUrl.search}`, init) : null;
        };
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        const model = hook.getCurrent();
        if (model.variant !== 'simple') throw new Error('Bot creation must use the ordinary composer');
        const screen = await renderScreen(<View>{renderInstructionsMenu(model.simpleProps)}</View>);
        try {
            expect(artifacts.list()).toHaveLength(0);
            expect(screen.findByTestId('new-session-instructions-attach')).not.toBeNull();
            const create = screen.findByTestId('new-session-instructions-create');
            expect(create).not.toBeNull();
            await act(async () => { await create!.props.onPress(); });
            expect(artifacts.list()).toHaveLength(1);
            const stored = readNewSessionDraftFromRepository({ scope, draftId });
            const entry = stored?.promptStack?.find(candidate => candidate.id === 'session.instructions');
            expect(entry).toMatchObject({ enabled: true, required: true, ref: { kind: 'doc', serverId: homeAScopeId } });
            const { promptCollectionItemHref } = await import('@/components/settings/prompts/collection/promptCollectionModel');
            expect(routeBoundary.push).toHaveBeenCalledWith(promptCollectionItemHref('doc', entry!.ref.artifactId, { serverId: homeAScopeId }));
            expect(stored?.input).toBe('');
            expect(stored?.instructionsDraft).toBeNull();
        } finally { await screen.unmount(); await hook.unmount(); }
    });

    it('keeps Instructions editing local and reopens the authored draft without creating an Artifact', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        routeBoundary.params = {};
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: '', sessionName: 'Caretaker', initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true },
            selectedMachineId: null, selectedPath: null, selectedProfileId: null, selectedSecretId: null,
            agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
        } });
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        const draft = { title: 'Caretaker instructions', markdown: 'Preserve the remit.' };
        try {
            const editor = hook.getCurrent().instructionsCreation;
            expect(editor?.getDraft()).toBeNull();
            if (!editor) throw new Error('Expected lazy Instructions editor model');
            const artifactReads = () => socketBoundary.fetches.mock.calls.filter(([url]) => String(url).includes('/artifacts'));
            const beforeArtifacts = artifactReads().length;
            socketBoundary.emits.mockClear();
            await act(async () => { editor.onDraftChange(draft); });
            expect(editor.titleStore.getPrompt()).toBe(draft.title);
            expect(editor.markdownStore.getPrompt()).toBe(draft.markdown);
            expect(editor.getDraft()).toEqual(draft);
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({ instructionsDraft: draft });
            expect(readNewSessionDraftFromRepository({ scope, draftId })).not.toHaveProperty('promptStack');
            expect(artifactReads()).toHaveLength(beforeArtifacts);
            expect(socketBoundary.emits).not.toHaveBeenCalled();
        } finally { await hook.unmount(); }
        resetSessionDraftRepositoryForTests();
        const reopened = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        try { expect(reopened.getCurrent().instructionsCreation?.getDraft()).toEqual(draft); }
        finally { await reopened.unmount(); }
    });

    it.each(['approve', 'reject'] as const)('settles Instructions Create through its native approval review (%s)', async decision => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        routeBoundary.params = {};
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: '', sessionName: 'Reviewed caretaker', initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true },
            selectedMachineId: null, selectedPath: null, selectedProfileId: null, selectedSecretId: null,
            agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
        } });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => scope.accountId, encryptionMode: 'plain' });
        artifactHttpBoundary = (url, init) => {
            const requestUrl = new URL(url);
            return requestUrl.origin === new URL(homeA.serverUrl).origin
                ? artifacts.handle(`${requestUrl.pathname}${requestUrl.search}`, init) : null;
        };
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        const { storage } = await import('@/sync/domains/state/storage');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const originalSettings = storage.getState().settings;
        const approvalSettings = settingsParse({
            ...storage.getState().settings,
            actionsSettingsV1: { v: 1, actions: { 'prompt_doc.create': { approvalRequiredSurfaces: ['ui'] } } },
        });
        accountHttpSettings = approvalSettings;
        await act(async () => { storage.getState().applySettingsForScope(scope, approvalSettings, 2); });
        const model = hook.getCurrent();
        if (model.variant !== 'simple') throw new Error('Expected ordinary Bot composer');
        const screen = await renderScreen(<View>{renderInstructionsMenu(model.simpleProps)}</View>);
        const { decodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
        const rowsOfKind = (kind: string) => artifacts.list().filter(row => {
            const header = decodePlainArtifactStoredContent(row.header);
            return header && typeof header === 'object' && 'kind' in header && header.kind === kind;
        });
        modalBoundary.show.mockClear();
        let answer: ((confirmed: boolean) => void) | undefined;
        let creating: Promise<unknown> | undefined;
        try {
            act(() => { creating = screen.findByTestId('new-session-instructions-create')!.props.onPress(); });
            await vi.waitFor(() => expect(modalBoundary.show).toHaveBeenCalledTimes(1));
            const review = modalBoundary.show.mock.calls[0]![0] as import('@/modal/types').CustomModalConfig;
            const reviewProps = review.props as { actionId: string; serverId: string; onAnswer(confirmed: boolean): void };
            expect(reviewProps).toMatchObject({ actionId: 'prompt_doc.create', serverId: homeAScopeId });
            expect(reviewProps.onAnswer).toBeTypeOf('function');
            answer = reviewProps.onAnswer;
            expect(rowsOfKind('approval_request.v1')).toHaveLength(0);
            expect(rowsOfKind('prompt_doc.v2')).toHaveLength(0);
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.instructionsDraft).toEqual({ title: 'Reviewed caretaker', markdown: '' });
            expect(routeBoundary.push).not.toHaveBeenCalled();
            expect(screen.findByTestId('new-session-instructions-create')?.props.disabled).toBe(true);
            await act(async () => { answer!(decision === 'approve'); await creating; });
            if (decision === 'approve') {
                await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })?.promptStack)
                    .toMatchObject([{ id: 'session.instructions', ref: { artifactId: rowsOfKind('prompt_doc.v2')[0]!.id, serverId: homeAScopeId } }]));
                expect(rowsOfKind('prompt_doc.v2')).toHaveLength(1);
                expect(readNewSessionDraftFromRepository({ scope, draftId })?.instructionsDraft).toBeNull();
                expect(routeBoundary.push).toHaveBeenCalledTimes(1);
                expect(screen.findByTestId('new-session-instructions-detach')).not.toBeNull();
            } else {
                expect(rowsOfKind('prompt_doc.v2')).toHaveLength(0);
                expect(readNewSessionDraftFromRepository({ scope, draftId })?.instructionsDraft).toEqual({ title: 'Reviewed caretaker', markdown: '' });
                expect(routeBoundary.push).not.toHaveBeenCalled();
                expect(screen.findByTestId('new-session-instructions.failed')).not.toBeNull();
                expect(screen.findByTestId('new-session-instructions-create')?.props.disabled).toBe(false);
            }
        } finally {
            answer?.(false);
            await screen.unmount(); await hook.unmount(); await creating;
            storage.getState().applySettingsForScope(scope, originalSettings, 3);
        }
    });

    it('keeps picked New Session Instructions, and the newer pick after a second one', async () => {
        const secret = new Uint8Array(32).fill(19);
        const { createLegacyAccountEncryptionCurrentnessFixture, createSealingLegacyAccountEncryptionCurrentnessFixture } =
            await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        let sealing: Awaited<ReturnType<typeof createSealingLegacyAccountEncryptionCurrentnessFixture>> | undefined;
        sessionHttpBoundary = (url) => {
            const { pathname, searchParams } = new URL(url);
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (pathname === '/v1/account/encryption/currentness') {
                return Response.json(searchParams.get('recipient') === 'seal' && sealing
                    ? sealing : createLegacyAccountEncryptionCurrentnessFixture({ secret }));
            }
            if (pathname === '/v1/account/project-rows/list') return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
            return null;
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('picked-instructions', {
            applyConnectionManager: true, recoverySecret: Buffer.from(secret).toString('base64url'),
        }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        sealing = await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: homeA.serverIdentityId!, accountId: scope.accountId });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => scope.accountId, encryptionMode: 'e2ee' });
        let artifactId: string;
        artifactHttpBoundary = (url, init) => {
            const requestUrl = new URL(url);
            return requestUrl.origin === new URL(homeA.serverUrl).origin
                ? artifacts.handle(`${requestUrl.pathname}${requestUrl.search}`, init) : null;
        };
        const { withUiPromptLibraryArtifactStore } = await import('@/sync/ops/promptLibrary/promptLibraryArtifactStore');
        await withUiPromptLibraryArtifactStore(async (_, account) => {
            const created = await account.createArtifactDocument({
                header: { v: 1, kind: 'prompt_doc.v2', title: 'Picked instructions' }, body: JSON.stringify({ v: 1, markdown: 'Record which checks ran.' }) });
            artifactId = created.artifactId;
        }, { serverId: scope.serverId, expectedAccountId: scope.accountId });
        const { seedNewSessionDraftV1 } = await import('../newSessionDraftSeed');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const draftId = seedNewSessionDraftV1({ scope, seed: { sessionName: 'Instructions from the Library' } })!;
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        const ref = { kind: 'doc', serverId: scope.serverId, artifactId } as const;
        const newerRef = { kind: 'doc', serverId: 'srv_offline_instructions_fixture', artifactId: crypto.randomUUID() } as const;
        const readEntry = () => readNewSessionDraftFromRepository({ scope, draftId })?.promptStack
            ?.find(entry => entry.id === 'session.instructions');
        const editor = hook.getCurrent().instructionsCreation!;
        modalBoundary.alert.mockClear();
        try {
            await act(async () => { await editor.selectReference(ref); });
            expect(readEntry()).toMatchObject({ ref });
            expect(editor.getEntry()).toMatchObject({ ref });
            await act(async () => { await editor.selectReference(newerRef); });
            expect(readEntry()).toMatchObject({ ref: newerRef });
            expect(modalBoundary.alert).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
        }
    });

    it.each(['attach', 'detach', 'neighbor-only', 'newer-authoring'] as const)('keeps newer Instructions %s and neighboring context when Create acknowledges late', async intent => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        routeBoundary.params = {};
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository, writeNewSessionInstructionsToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: '', sessionName: 'Caretaker', initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true },
            selectedMachineId: null, selectedPath: null, selectedProfileId: null, selectedSecretId: null,
            agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
        } });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => scope.accountId, encryptionMode: 'plain' });
        artifactHttpBoundary = (url, init) => {
            const requestUrl = new URL(url);
            return requestUrl.origin === new URL(homeA.serverUrl).origin
                ? artifacts.handle(`${requestUrl.pathname}${requestUrl.search}`, init) : null;
        };
        const acknowledgement = createDeferred<void>();
        if (intent === 'attach') {
            const { encodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER } =
                await import('@happier-dev/protocol/storage/artifactStoredContent');
            artifacts.replaceStoredRow({
                id: 'newer-selected-doc', ownerAccountId: 'other-account', access: 'view', encryptionMode: 'plain',
                header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Shared instructions' }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown: 'Take notes.' }) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1,
            });
            artifacts.seedAccountGrant('newer-selected-doc', scope.accountId, 'view');
        }
        const rowCountAfterCreate = artifacts.list().length + 1;
        artifacts.afterNextCreate(() => acknowledgement.promise);
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        const model = hook.getCurrent();
        if (model.variant !== 'simple') throw new Error('Expected Bot composer');
        const screen = await renderScreen(<View>{renderInstructionsMenu(model.simpleProps)}</View>);
        let creating: Promise<unknown> | undefined;
        try {
            act(() => { creating = screen.findByTestId('new-session-instructions-create')!.props.onPress(); });
            await vi.waitFor(() => expect(artifacts.list()).toHaveLength(rowCountAfterCreate));
            const sibling = { id: 'neighbor', ref: { kind: 'doc', serverId: homeAScopeId, artifactId: 'neighbor-doc' }, enabled: true, placement: 'system_append' } as const;
            const laterAuthoring = { title: 'Newer remit', markdown: 'Continue editing this draft' };
            await act(async () => {
                writeNewSessionInstructionsToRepository({ scope, draftId,
                    instructionsDraft: hook.getCurrent().instructionsCreation!.getDraft(), promptStack: [sibling] });
                if (intent === 'newer-authoring') hook.getCurrent().instructionsCreation!.onDraftChange(laterAuthoring);
                else if (intent !== 'neighbor-only') await hook.getCurrent().instructionsCreation!.selectReference(intent === 'attach'
                    ? { kind: 'doc', serverId: homeAScopeId, artifactId: 'newer-selected-doc' } : null);
            });
            const currentStack = readNewSessionDraftFromRepository({ scope, draftId })!.promptStack;
            if (intent === 'attach') {
                const attached = currentStack?.find(entry => entry.id === 'session.instructions');
                expect(attached).toMatchObject({ ref: { artifactId: 'newer-selected-doc' } });
                expect(attached).not.toHaveProperty('own');
            }
            await act(async () => { acknowledgement.resolve(); await creating; });
            if (intent === 'neighbor-only' || intent === 'newer-authoring') {
                expect(readNewSessionDraftFromRepository({ scope, draftId })?.promptStack).toMatchObject([
                    ...currentStack!, { id: 'session.instructions', ref: { artifactId: artifacts.list()[0]!.id } },
                ]);
                if (intent === 'neighbor-only') expect(routeBoundary.push).toHaveBeenCalledTimes(1);
                else expect(routeBoundary.push).not.toHaveBeenCalled();
            } else {
                expect(readNewSessionDraftFromRepository({ scope, draftId })?.promptStack).toEqual(currentStack);
                expect(routeBoundary.push).not.toHaveBeenCalled();
            }
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.instructionsDraft).toEqual(intent === 'newer-authoring' ? laterAuthoring : null);
            expect(artifacts.list()).toHaveLength(rowCountAfterCreate);
            expect(screen.findByTestId('new-session-instructions.failed')).toBeNull();
        } finally { acknowledgement.resolve(); await creating; await screen.unmount(); await hook.unmount(); }
    });

    it.each([false, true])('keeps a late Instructions Save in its captured draft and preserves newer authoring (replaceDraft=%s)', async replaceDraft => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        routeBoundary.params = {};
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const firstId = crypto.randomUUID();
        const secondId = crypto.randomUUID();
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const blank = { input: '', selectedMachineId: null, selectedPath: null, selectedProfileId: null, selectedSecretId: null,
            agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 1 } as const;
        for (const draftId of [firstId, secondId]) writeNewSessionDraftToRepository({ scope, draftId,
            materializationIntent: 'seeded', draft: blank });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => scope.accountId, encryptionMode: 'plain' });
        artifactHttpBoundary = (url, init) => {
            const requestUrl = new URL(url);
            return requestUrl.origin === new URL(homeA.serverUrl).origin
                ? artifacts.handle(`${requestUrl.pathname}${requestUrl.search}`, init) : null;
        };
        const acknowledgement = createDeferred<void>();
        artifacts.afterNextCreate(() => acknowledgement.promise);
        let hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId: firstId });
        socketBoundary.emits.mockClear();
        let save: ReturnType<NonNullable<ReturnType<typeof hook.getCurrent>['instructionsCreation']>['saveDraft']> | undefined;
        try {
            await act(async () => {
                const editor = hook.getCurrent().instructionsCreation;
                if (!editor) throw new Error('Expected Instructions editor');
                editor.onDraftChange({ title: 'First remit', markdown: 'First document' });
                save = editor.saveDraft();
                await vi.waitFor(() => expect(artifacts.list()).toHaveLength(1));
            });
            if (replaceDraft) {
                // New Session owns a stable draft id for its mounted lifetime;
                // replacing the route opens a new model, not new props on it.
                await hook.unmount();
                hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId: secondId });
            }
            const secondDraft = { title: 'Second remit', markdown: 'Keep this unsaved draft' };
            await act(async () => { hook.getCurrent().instructionsCreation?.onDraftChange(secondDraft); });
            await act(async () => { acknowledgement.resolve(); await save; });
            expect(hook.getCurrent().instructionsCreation?.getDraft()).toEqual(secondDraft);
            const activeDraftId = replaceDraft ? secondId : firstId;
            expect(readNewSessionDraftFromRepository({ scope, draftId: activeDraftId })).toMatchObject({ instructionsDraft: secondDraft });
            if (replaceDraft) expect(readNewSessionDraftFromRepository({ scope, draftId: secondId })).not.toHaveProperty('promptStack');
            expect(readNewSessionDraftFromRepository({ scope, draftId: firstId })).toMatchObject({ instructionsDraft: replaceDraft ? null : secondDraft,
                promptStack: [{ id: 'session.instructions', ref: { kind: 'doc', serverId: homeAScopeId, artifactId: artifacts.list()[0]!.id } }] });
            expect(socketBoundary.emits).not.toHaveBeenCalled();
        } finally { acknowledgement.resolve(); await save; await hook.unmount(); }
    });

    it('refuses a captured Instructions Save after another Account signs into the same Home', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        routeBoundary.params = {};
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const authored = { title: 'Private A remit', markdown: 'Only Account A may create this document.' };
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-b', encryptionMode: 'plain' });
        artifactHttpBoundary = (url, init) => {
            const requestUrl = new URL(url);
            return requestUrl.origin === new URL(homeA.serverUrl).origin
                ? artifacts.handle(`${requestUrl.pathname}${requestUrl.search}`, init) : null;
        };
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        try {
            await act(async () => { hook.getCurrent().instructionsCreation?.onDraftChange(authored); });
            const capturedSave = hook.getCurrent().instructionsCreation?.saveDraft;
            if (!capturedSave) throw new Error('Expected captured Instructions Save');
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const lifetimeA = captureActiveServerAccountScopeLifetime();
            if (!lifetimeA) throw new Error('Expected Account A lifetime');
            let result: Awaited<ReturnType<typeof capturedSave>> = null;
            await act(async () => {
                const token = tokenFor('account-b');
                expect(await TokenStorage.setCredentialsForServerUrl(homeA.serverUrl, { serverId: homeAScopeId }, { token })).toBe(true);
                await sync!.switchServer({ token });
                (await import('@/sync/runtime/orchestration/appliedActiveServerRuntime')).publishAppliedActiveServerSnapshot(profiles.getActiveServerSnapshot());
                expect(lifetimeA.isCurrent()).toBe(false);
                expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual({ serverId: homeAScopeId, accountId: 'account-b' });
                // Connection restoration precedes React's next committed leaf.
                // An event on that captured editor must not borrow B's Account.
                result = await capturedSave();
            });
            expect(result, JSON.stringify(result)).toMatchObject({ createdRef: null,
                result: { ok: false, errorCode: 'action_account_scope_changed' } });
            expect(artifacts.list()).toHaveLength(0);
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({ instructionsDraft: authored });
        } finally { await hook.unmount(); }
    });

    it('keeps a refused Bot start on the draft with its first message and files', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('', { applyConnectionManager: true }));
        await waitForReceivedAccountSettings();
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const { seedAndOpenNewSession } = await import('../newSessionSeedComposer');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        expect(seedAndOpenNewSession({ scope, createDraftId: () => draftId, isCurrent: () => true,
            navigateToNewSession: () => {},
            seed: { prompt: 'Read my note', placement: { kind: 'exactTarget', serverId: homeAScopeId,
                machineId: 'machine-b', directory: '/workspace/project' },
                currentUiContext: { navigation: { area: 'sessions', screen: 'tab.sessions', title: 'Sessions' }, commands: [] } },
            configurationDraft: { input: '', sessionName: 'Note helper', selectedMachineId: 'machine-b',
                selectedPath: '/workspace/project', targetServerId: homeAScopeId, selectedProfileId: null,
                selectedSecretId: null, agentType: 'codex', backendTarget: { kind: 'backend', backendId: 'codex' },
                permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
                initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true } },
        }).kind).toBe('opened');
        routeBoundary.params = { draftId, machineId: 'machine-b', directory: '/workspace/project', spawnServerId: homeAScopeId,
            draftServerId: scope.serverId, draftAccountId: scope.accountId };
        const { resolveNewSessionDraftAttachmentFlowId } = await import('../attachments/newSessionDraftAttachmentFlowId');
        const { newSessionAttachmentDraftKey, writeNewSessionAttachmentDrafts, readNewSessionAttachmentDrafts,
            subscribeNewSessionAttachmentDraftRemoval } = await import('../attachments/newSessionAttachmentDraftStore');
        const { flushAttachmentDraftsForKey } = await import('@/components/sessions/attachments/attachmentDraftMemoryStore');
        const flowId = resolveNewSessionDraftAttachmentFlowId(draftId);
        const file = { id: 'notes', source: { kind: 'memory' as const, name: 'notes.txt', mimeType: 'text/plain',
            bytes: new TextEncoder().encode('Remember this') }, status: 'pending' as const };
        writeNewSessionAttachmentDrafts(flowId, [file], scope);
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId,
            additionalMachine: { id: 'machine-c', host: 'Other computer' } });
        const readAttachments = () => {
            const model = hook.getCurrent();
            return (model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer)
                .composerDocument?.attachmentRowItems.map(({ kind, label }) => ({ kind, label }));
        };
        // A mounted attachment controller subscribes to this exact draft, even while the target changes.
        const removed = vi.fn();
        const unsubscribe = subscribeNewSessionAttachmentDraftRemoval(flowId, removed, scope);
        try {
            await flushAttachmentDraftsForKey(newSessionAttachmentDraftKey(flowId, scope));
            expect(readAttachments()).toMatchObject([{ kind: 'badge', label: 'Sessions' }]);
            expect(hook.getCurrent().botCreation).toBeDefined();
            socketBoundary.result = { type: 'error', code: 'machine_offline', retryable: true };
            await act(async () => { await readProductionCreateAction(hook.getCurrent())(); });
            expect(sessionSpawnCalls()).toHaveLength(1);
            expect(sessionSpawnCalls()[0]?.input).toMatchObject({ initialInput: { text: 'Read my note' } });
            expect(readNewSessionAttachmentDrafts(flowId, scope)).toMatchObject([file]);
            const refusal = hook.getCurrent().botCreation?.start?.refusal;
            expect(refusal?.reason).toBeTruthy();
            expect(refusal?.retry).toBeTypeOf('function');
            expect(modalBoundary.alert).not.toHaveBeenCalled();
            refusal?.showDetails?.();
            expect(modalBoundary.alert).toHaveBeenCalledWith(
                'approvals.technicalDetails', expect.stringContaining('machine_offline'),
            );
            modalBoundary.alert.mockClear();
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({
                input: 'Read my note',
            });
            expect(readAttachments()).toMatchObject([{ kind: 'badge', label: 'Sessions' }]);
            await vi.waitFor(() => expect(hook.getCurrent().botCreation?.start?.computers.map(({ key, name }) => ({ key, name })))
                .toEqual([{ key: 'machine-c', name: 'Other computer' }]));
            // Route the action boundary to the replacement Machine, as the real destination does.
            await arrangeProductionCreateBoundary({ activeServerId: homeAScopeId, targetServerId: homeAScopeId,
                routeMachineId: 'machine-c', additionalMachine: { id: 'machine-b', host: 'home-b-machine' } });
            await act(async () => { hook.getCurrent().botCreation?.start?.computers[0]?.use(); });
            await hook.rerender();
            await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({
                selectedMachineId: 'machine-c', input: 'Read my note',
            }));
            expect(hook.getCurrent().botCreation?.start?.refusal).toBeUndefined();
            expect(readNewSessionAttachmentDrafts(flowId, scope)).toMatchObject([file]);
            expect(readAttachments()).toMatchObject([{ kind: 'badge', label: 'Sessions' }]);
            expect(sessionSpawnCalls()).toHaveLength(1);
            expect(removed).not.toHaveBeenCalled();
            socketBoundary.result = { type: 'success', disposition: 'created', sessionId: 'bot-on-other-computer',
                executionTarget: { serverId: scope.serverId, machineId: 'machine-c' },
                organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'accepted', localId: 'test-first-turn' } };
            await act(async () => { await readProductionCreateAction(hook.getCurrent())(); });
            expect(sessionSpawnCalls()).toHaveLength(2);
            expect(sessionSpawnCalls()[1]?.input).toMatchObject({
                executionTarget: { machineId: 'machine-c' }, initialInput: { text: 'Read my note' },
            });
            expect(sessionSpawnCalls()[1]?.input.creationKey).not.toBe(sessionSpawnCalls()[0]?.input.creationKey);
            expect(modalBoundary.alert).not.toHaveBeenCalled();
        } finally { unsubscribe(); await hook.unmount(); }
    });

    it('says once that the computer of a Bot draft is off', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const { seedAndOpenNewSession } = await import('../newSessionSeedComposer');
        expect(seedAndOpenNewSession({ scope, createDraftId: () => draftId, isCurrent: () => true,
            navigateToNewSession: () => {},
            seed: { prompt: 'Read my note', placement: { kind: 'exactTarget', serverId: homeAScopeId,
                machineId: 'machine-b', directory: '/workspace/project' } },
            configurationDraft: { input: '', sessionName: 'Note helper', selectedMachineId: 'machine-b',
                botTemplate: { source: { kind: 'artifact', serverId: homeAScopeId, artifactId: 'note-helper' }, version: '1.0.0' },
                selectedPath: '/workspace/project', targetServerId: homeAScopeId, selectedProfileId: null,
                selectedSecretId: null, agentType: 'codex', backendTarget: { kind: 'backend', backendId: 'codex' },
                permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
                initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true } },
        }).kind).toBe('opened');
        routeBoundary.params = { draftId, machineId: 'machine-b', directory: '/workspace/project', spawnServerId: homeAScopeId,
            draftServerId: scope.serverId, draftAccountId: scope.accountId };
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId });
        try {
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { recordMachineRequestFailed } = await import('@/sync/domains/machines/reachability/machineReachability');
            await act(async () => {
                recordMachineRequestFailed({ ...scope, machineId: 'machine-b' });
                storage.getState().applyMachines(machineHttpSnapshots.get(new URL(homeA.serverUrl).origin)!
                    .map(machine => ({ ...machine, active: false, activeAt: 1,
                        metadata: { ...machine.metadata!, displayName: undefined, host: 'workshop' } })), true, { sourceServerId: homeAScopeId });
            });
            await vi.waitFor(() => expect(hook.getCurrent().botCreation?.start?.offline).toBe(true));
            // A computer nobody renamed is still named where the template's missing software is said.
            expect(hook.getCurrent().botCreation?.template?.computer.name).toBe('workshop');
            const model = hook.getCurrent();
            expect((model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer).connectionStatus).toBeUndefined();
        } finally { await hook.unmount(); }
    });

    it.each(['removed', 'read_delayed', 'read_failed', 'failed', 'already_delivered', 'delivery_unknown', 'opens', 'computer_unavailable', 'lost_acknowledgement', 'first_submit_rejected', 'send_before_prepared_read', 'send_before_prepared_read_unavailable', 'resend_after_switch', 'resend_without_switch'] as const)('hands off a prepared Bot first turn through the Home (%s)', async outcome => {
        const { SESSION_LAUNCH_HEADER_V1 } = await import('@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1');
        const { BotTemplateReleaseV1Schema, projectBotTemplateArtifactHeaderV1 } = await import('@happier-dev/protocol/bots/templates/botTemplateV1');
        const { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
        const { PROMPT_LIBRARY_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
        const { roleInstructionsFromTextV1 } = await import('@happier-dev/protocol/prompts/roles/roleInstructionsV1');
        const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
        const { CURRENT_PENDING_INPUT_PROTOCOL_VERSION } = await import('@happier-dev/protocol/clientCompatibility/primitives');
        const { SessionPendingTemplateOnboardingRequestV1Schema } = await import('@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1');
        const { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1,
            PROFILE_TRANSFER_ROUTE_V1, ProfileRowMutationV1Schema, ProfileRowReadRequestV1Schema } = await import('@happier-dev/protocol/profiles/profileRecordV1');
        const { buildServerFeaturesResponse } = await import('@/hooks/server/serverFeaturesTestUtils');
        const { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } = await import('@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1');
        const { createPlainAccountEncryptionCurrentnessHttpResponse } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
        const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { machineRowKeysFixture } = await import('../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit');
        const { default: nacl } = await import('tweetnacl');
        const { writeNewSessionDraftToRepository, readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const metadata = createSessionMetadataHttpBoundary(() => ({}));
        const firstText = 'Check the build output first.\nKeep this second line.';
        const draftId = crypto.randomUUID();
        const oldMachine = 'machine-b';
        const newMachine = 'machine-c';
        const preparedId = 'retargeting-old-session';
        const replacementId = 'retargeting-new-session';
        const oldInstallation = { installationId: 'offline-installation',
            ...machineRowKeysFixture(installationKeyPairFixture(new Uint8Array(32).fill(23)), 'offline-installation') };
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '',
            content: { v: 1, identity: { name: 'Build helper', description: 'Read the build output' },
                startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'build-preset', name: 'Build',
                    createdAt: 1, updatedAt: 1 }), role: { name: 'Build', instructions: roleInstructionsFromTextV1('Read build output.'),
                    runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } } });
        const artifact = { v: 1 as const, state: 'released' as const, release };
        const artifactId = 'released-build-template';
        const releasedRow = { id: artifactId, ownerAccountId: 'account-a', access: 'owner', publicAudience: 'none',
            encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(artifact)), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1 } as const;
        artifacts.replaceStoredRow(releasedRow);
        const presets = new Map<string, { id: string; revision: number; content: ReturnType<typeof ProfileRowMutationV1Schema.parse>['content'] }>();
        const withdrawal = createDeferred<void>();
        const initialRead = createDeferred<void>();
        const { MACHINE_PREPARED_BIRTH_PROJECTION_V1, MachineReadBatchRequestV1Schema } = await import('@happier-dev/protocol/machines/machineReadBatchV1');
        const preparedTargetRead = createDeferred<'available' | 'unavailable'>();
        let preparedTargetReadStarted = false;
        let preparedTargetReadRecovered = false;
        const delaysRead = outcome === 'read_delayed' || outcome === 'read_failed';
        const resends = outcome === 'resend_after_switch' || outcome === 'resend_without_switch';
        const removes = outcome === 'removed' || outcome === 'read_delayed' || outcome === 'computer_unavailable' || resends;
        const delivered = outcome === 'already_delivered' || outcome === 'delivery_unknown';
        let pendingReads = 0;
        let admittedComputerUnavailable = false;
        let accountModeChanged = false;
        const preparedBirths: string[] = [];
        const attemptedInputs: { sessionId: string; localId: string }[] = [];
        const replacementTurns: unknown[] = [];
        const admitted: Array<ReturnType<typeof SessionPendingTemplateOnboardingRequestV1Schema.parse>['request']> = [];
        const withdrawRequests: string[] = [];
        let withdrawalSettled = false;
        let oldTag: string | null = null;
        let bound = false;
        let createdReplacement = false;
        sessionHttpBoundary = async (url, init) => {
            const { origin, pathname, searchParams } = new URL(url);
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
                const features = buildServerFeaturesResponse();
                return Response.json({
                    features: { ...features.features, bots: { enabled: true } },
                    capabilities: {
                        ...features.capabilities,
                        serverIdentity: { serverIdentityId: 'srv_home_a_bot_retarget' },
                        accountStoredContentCompatibility: {
                            v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                            currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                            declarationTransport: 'http-header-and-socket-auth-v1',
                        },
                        session: { ...features.capabilities.session, pendingInput: { protocolVersion: CURRENT_PENDING_INPUT_PROTOCOL_VERSION } },
                    },
                });
            }
            if (pathname === '/v1/machines/read-batch' || pathname === `/v1/machines/${oldMachine}` || pathname === `/v1/machines/${newMachine}`) {
                const machineRow = (id: string) => {
                    const machine = machineHttpSnapshots.get(origin)?.find(row => row.id === id);
                    if (!machine) return null;
                    if (id === newMachine) return sessionCreationHttpBoundaries.get(origin)?.projectMachineRow(init) ?? null;
                    const row = createPlainMachineRowFixture({ id, machine, accountId: 'account-a' });
                    return { ...row, accessClass: 'full', ...oldInstallation };
                };
                if (pathname.endsWith('/read-batch')) {
                    if ((outcome === 'send_before_prepared_read' || outcome === 'send_before_prepared_read_unavailable')
                        && new Headers(init?.headers).get('accept') === MACHINE_PREPARED_BIRTH_PROJECTION_V1
                        && MachineReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body))).machineIds.includes(oldMachine)) {
                        preparedTargetReadStarted = true;
                        if (!preparedTargetReadRecovered && await preparedTargetRead.promise === 'unavailable') {
                            return Response.json({ error: 'unavailable' }, { status: 503 });
                        }
                    }
                    return createMachineReadBatchResponseFixture(init?.body, machineRow);
                }
                return Response.json({ machine: machineRow(pathname.split('/').at(-1)!) });
            }
            if (pathname === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`) return Response.json({ status: 'absent' });
            if (pathname === PROFILE_ROWS_ROUTE_V1) return Response.json({ status: 'listed', rows: [...presets.values()],
                nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: presets.size, transferControl: { status: 'absent' } });
            if (pathname === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: presets.size });
            if (pathname === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (pathname === PROFILE_RECORD_READ_ROUTE_V1) {
                const { id, includeTransferControl } = ProfileRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
                const row = presets.get(id);
                const read = row ? { status: 'present', content: row.content, revision: row.revision } : { status: 'absent' };
                return Response.json(includeTransferControl ? { row: read, transferControl: { status: 'absent' } } : read);
            }
            if (pathname === PROFILE_RECORDS_ROUTE_V1) {
                const mutation = ProfileRowMutationV1Schema.parse(JSON.parse(String(init?.body)));
                const existing = presets.get(mutation.id);
                if (existing) return Response.json({ status: 'conflict', revision: existing.revision });
                presets.set(mutation.id, { id: mutation.id, revision: 1, content: mutation.content });
                return Response.json({ status: 'updated', revision: 1, cursor: presets.size, referenceGuardRevision: presets.size });
            }
            if (pathname === '/v1/sessions' && init?.method === 'POST') {
                const { tag } = JSON.parse(String(init.body)) as { tag: string };
                oldTag ??= tag;
                preparedBirths.push(tag);
                expect(JSON.parse(new Headers(init.headers).get(SESSION_LAUNCH_HEADER_V1) ?? 'null')).toMatchObject({
                    machineId: oldMachine, installationId: oldInstallation.installationId, preparedFirstMessage: true,
                });
                const id = tag === oldTag ? preparedId : replacementId;
                return metadata.createSessionFromPost(id, init);
            }
            if (pathname === '/v2/sessions/lookup-by-tags') {
                const { tags } = JSON.parse(String(init?.body)) as { tags: string[] };
                const row = oldTag && tags.includes(oldTag) ? await metadata.handle(new URL(`/v2/sessions/${preparedId}`, url))?.json() : null;
                return Response.json({ sessions: row ? [row.session] : [] });
            }
            if (outcome !== 'opens' && outcome !== 'first_submit_rejected' && admitted.length > 0 && (init?.method ?? 'GET') === 'GET'
                && pathname === `/v2/sessions/${preparedId}`) {
                return Response.json({ error: 'Session not found' }, { status: 404 });
            }
            if (pathname === `/v1/access-keys/${preparedId}/${oldMachine}`
                || (resends && pathname === `/v1/access-keys/${replacementId}/${oldMachine}`)) {
                if (init?.method !== 'POST') return Response.json({ accessKey: bound ? { data: 'bound-key' } : null });
                bound = true;
                return Response.json({ success: true, accessKey: { data: JSON.parse(String(init.body)).data } });
            }
            if (pathname.endsWith('/data-key/envelopes')) return Response.json({ status: 'required', items: [], nextCursor: null,
                summary: { prepared: 0, pending: 0, invalid: 0, recipientKeyUnavailable: 0 } });
            if (pathname.endsWith('/pending/template-onboarding')) {
                const { request } = SessionPendingTemplateOnboardingRequestV1Schema.parse(JSON.parse(String(init?.body)));
                attemptedInputs.push({ sessionId: request.sessionId, localId: request.localId });
                if (outcome === 'first_submit_rejected' && attemptedInputs.length === 1) {
                    return Response.json({ v: 1, result: { status: 'rejected', code: 'session_input_machine_binding_unavailable' } });
                }
                admitted.push(request);
                if (resends && request.sessionId === replacementId) {
                    const response = metadata.handle(new URL(`/v2/sessions/${replacementId}`, url));
                    const { SessionCurrentProjectionRecordV1Schema } = await import('@happier-dev/protocol/sessions/listing/response');
                    const session = SessionCurrentProjectionRecordV1Schema.parse((await response?.json())?.session);
                    metadata.replaceSession(replacementId, { ...session, pendingCount: 1, pendingVersion: 1 });
                }
                if (outcome === 'lost_acknowledgement') {
                    admittedComputerUnavailable = true;
                    return new Response(null, { status: 502 });
                }
                return Response.json({ v: 1, result: { status: 'accepted', localId: request.localId },
                    ...(request.preparedFirstMessage ? { waiting: { machineId: request.targetMachineId } } : {}) });
            }
            if (resends && pathname === `/v1/sessions/${replacementId}/messages`) {
                return Response.json({ messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
            }
            if (pathname.startsWith(`/v2/sessions/${preparedId}/messages/by-local-id/`)) {
                return Response.json({ error: 'Message not found' }, { status: 404 });
            }
            if (pathname === `/v2/sessions/${preparedId}/pending`) {
                const pending = admitted.find(row => row.sessionId === preparedId && row.localId === searchParams.get('activationRequestId'));
                if (!pending) return Response.json({ pending: [] });
                pendingReads += 1;
                if (delaysRead) await initialRead.promise;
                if (outcome === 'read_failed') return Response.json({ error: 'unavailable' }, { status: 503 });
                if (withdrawalSettled && removes) {
                    return Response.json({ pending: [], preparedFirstInput: true, preparedFirstWithdrawn: true });
                }
                if (withdrawalSettled && delivered) {
                    return Response.json({ pending: [], preparedFirstInput: true });
                }
                if (accountModeChanged) return Response.json({ pending: [], preparedFirstInput: true,
                    preparedFirstResendRequired: 'account_encryption_changed' });
                return Response.json({ pending: [], preparedFirstInput: true,
                    ...(admittedComputerUnavailable ? { preparedFirstResendRequired: 'computer_unavailable' } : { waiting: { machineId: oldMachine } }) });
            }
            if (pathname.endsWith('/withdraw')) {
                withdrawRequests.push(pathname);
                await withdrawal.promise;
                withdrawalSettled = true;
                return outcome === 'failed' ? Response.json({ error: 'unavailable' }, { status: 503 })
                    : Response.json({ ok: true, outcome: removes ? 'removed' : outcome });
            }
            // The real receiving start boundary has committed the Session before it returns success.
            if (!createdReplacement && sessionSpawnCalls().length > 0) {
                metadata.replaceSession(replacementId, createPlainSessionCurrentProjectionRecordFixture({
                    id: replacementId, active: true,
                    metadata: { path: '/workspace/build-bot', host: 'Other computer', machineId: newMachine },
                }));
                createdReplacement = true;
            }
            if (pathname === `/v2/sessions/${replacementId}/pending`) {
                if (resends && (init?.method ?? 'GET') === 'GET') {
                    const pending = admitted.filter(row => row.sessionId === replacementId).map(row => ({
                        localId: row.localId, messageRole: 'user', content: row.content, requestedAction: row.requestedAction,
                        status: 'queued', deliveryStatus: { status: 'queued' }, position: 0,
                        createdAt: 1, updatedAt: 1, discardedAt: null, discardedReason: null, authorAccountId: 'account-a', accountActor: null,
                    }));
                    return Response.json({ pending, pendingVersion: 1 });
                }
                if (init?.method !== 'POST') return Response.json({ pending: [] });
                const body = JSON.parse(String(init.body)) as { localId: string; content: unknown; requestedAction: unknown };
                replacementTurns.push(body);
                return Response.json({ didWrite: true, requestedAction: body.requestedAction,
                    pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1,
                    pending: { localId: body.localId, content: body.content, requestedAction: body.requestedAction,
                        status: 'queued', deliveryStatus: { status: 'queued' }, position: 0,
                        createdAt: 1, updatedAt: 1, discardedAt: null, discardedReason: null, authorAccountId: 'account-a', accountActor: null } });
            }
            return createPlainAccountEncryptionCurrentnessHttpResponse(pathname) ?? coreHttp(pathname) ?? metadata.handle(url, init);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('bot-retarget', { applyConnectionManager: true }));
        artifactHttpBoundary = (url, init) => {
            const request = new URL(url);
            return request.origin === new URL(homeA.serverUrl).origin ? artifacts.handle(`${request.pathname}${request.search}`, init) : null;
        };
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        await arrangeProductionCreateBoundary({ activeServerId: scope.serverId, targetServerId: scope.serverId,
            routeMachineId: newMachine, additionalMachine: { id: oldMachine, host: 'Offline computer',
                overrides: { active: false, activeAt: Date.now() - 10 * 60_000, presenceProtocolVersion: 1 } } });
        const receiver = sessionCreationHttpBoundaries.get(new URL(homeA.serverUrl).origin);
        if (!receiver) throw new Error('Expected the receiving Session creation boundary');
        socketBoundary.result = { type: 'success', disposition: 'created', sessionId: replacementId,
            executionTarget: { serverId: scope.serverId, machineId: newMachine },
            organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: firstText, sessionName: 'Build helper', botTemplate: { source: { kind: 'artifact', serverId: scope.serverId, artifactId },
                version: release.version, ...(resends ? { revision: { headerVersion: 1, bodyVersion: 1 } } : {}) },
            initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true },
            selectedMachineId: oldMachine, selectedPath: null, directoryKind: 'managed', targetServerId: scope.serverId,
            selectedProfileId: null, selectedSecretId: null, agentType: 'codex', backendTarget: { kind: 'backend', backendId: 'codex' },
            permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
        } });
        routeBoundary.params = { draftId, machineId: oldMachine, directoryKind: 'managed', spawnServerId: scope.serverId,
            draftServerId: scope.serverId, draftAccountId: scope.accountId };
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { NewBotDraftHeader } = await import('@/components/sessions/bots/NewBotDraftHeader');
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}><NewSessionScreen presentation="screen" /></InjectedAuthProvider>);
        const readBot = (): React.ComponentProps<typeof NewBotDraftHeader>['botCreation'] =>
            screen.findByType(NewBotDraftHeader).props.botCreation;
        const readStart = () => readBot().start;
        const readDraft = () => readNewSessionDraftFromRepository({ scope, draftId });
        try {
            if (outcome === 'send_before_prepared_read' || outcome === 'send_before_prepared_read_unavailable') {
                await vi.waitFor(() => expect(preparedTargetReadStarted).toBe(true));
                await screen.pressByTestIdAsync('new-session-composer-send');
                // The web composer defers creation until the press event has finished.
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
                expect(preparedBirths).toHaveLength(0);
                if (outcome === 'send_before_prepared_read_unavailable') {
                    // Keep the computer offline while the Home's target read fails and recovers.
                    await act(async () => {
                        preparedTargetRead.resolve('unavailable');
                        await new Promise(resolve => setTimeout(resolve, 0));
                    });
                    const notice = screen.findByTestId('bot-draft-start');
                    expect(notice).toBeTruthy();
                    expect(screen.getTextContent(notice!).split(/\s+/)).toContain('botTemplates.computerOff');
                    expect(preparedBirths).toHaveLength(0);
                    expect(admitted).toHaveLength(0);
                    expect(readDraft()).toMatchObject({ input: firstText, selectedMachineId: oldMachine });
                    expect(composerText(screen.root.findByType(AgentInput))).toBe(firstText);
                    preparedTargetReadRecovered = true;
                    await screen.pressByTestIdAsync('new-session-composer-send');
                } else {
                    await act(async () => { preparedTargetRead.resolve('available'); });
                }
                await vi.waitFor(() => expect(readStart()?.waiting?.machineId).toBe(oldMachine));
                expect(admitted).toHaveLength(1);
                expect(preparedBirths).toEqual([expect.any(String)]);
                expect(admitted[0]).toMatchObject({ targetMachineId: oldMachine, preparedFirstMessage: true, content: { t: 'plain',
                    v: { role: 'user', content: { type: 'text', text: firstText } } } });
                expect(receiver.requests).toHaveLength(0);
                return;
            }
            await vi.waitFor(() => {
                const { template, start } = readBot();
                expect({ template: template && { status: template.status, refusal: template.refusal?.reason,
                    computer: template.computer }, startsWhenOn: start?.startsWhenOn }).toMatchObject({
                    template: { status: 'ready', computer: { state: 'offline', name: 'Offline computer' } }, startsWhenOn: true,
                });
            });
            await screen.pressByTestIdAsync('new-session-composer-send');
            await vi.waitFor(() => expect(preparedBirths).toHaveLength(1));
            await vi.waitFor(() => expect(metadata.writes).toContain(preparedId));
            if (outcome === 'first_submit_rejected') {
                expect(attemptedInputs).toHaveLength(1);
                expect(composerText(screen.root.findByType(AgentInput))).toBe(firstText);
                await vi.waitFor(() => expect(screen.root.findByType(AgentInput).props.isSendDisabled).not.toBe(true));
                await screen.pressByTestIdAsync('new-session-composer-send');
                await vi.waitFor(() => expect(attemptedInputs).toHaveLength(2));
                expect(attemptedInputs).toEqual([expect.objectContaining({ sessionId: preparedId }), attemptedInputs[0]]);
                expect(preparedBirths).toEqual([expect.any(String), preparedBirths[0]]);
                expect(admitted).toHaveLength(1);
                await vi.waitFor(() => expect(routeBoundary.replace).toHaveBeenCalledTimes(1));
                const href = new URL(String(routeBoundary.replace.mock.calls[0]?.[0]), homeA.serverUrl);
                expect(href.pathname).toBe(`/session/${preparedId}`);
                expect(href.searchParams.get('preparedBotDraftId')).toBe(draftId);
                expect(receiver.requests).toHaveLength(0);
                return;
            }
            await vi.waitFor(() => expect(admitted).toHaveLength(1));
            const first = admitted[0];
            expect(first).toMatchObject({ targetMachineId: oldMachine, preparedFirstMessage: true, content: { t: 'plain',
                v: { role: 'user', content: { type: 'text', text: firstText } } } });
            expect(preparedBirths).toHaveLength(1);
            if (outcome === 'opens') {
                await vi.waitFor(() => expect(routeBoundary.replace).toHaveBeenCalledTimes(1));
                const href = new URL(String(routeBoundary.replace.mock.calls[0]?.[0]), homeA.serverUrl);
                expect(href.pathname).toBe(`/session/${preparedId}`);
                expect(href.searchParams.get('serverId')).toBe(scope.serverId);
                expect(href.searchParams.get('preparedBotDraftId')).toBe(draftId);
                expect(readDraft()).toMatchObject({ input: firstText, launchUserAttemptId: expect.any(String) });
                expect(withdrawRequests).toEqual([]);
                expect(receiver.requests).toHaveLength(0);
                return;
            }
            if (delaysRead) {
                await vi.waitFor(() => expect(pendingReads).toBeGreaterThan(0));
                expect(readStart()?.waiting).toBeUndefined();
            } else if (outcome !== 'lost_acknowledgement') {
                await vi.waitFor(() => expect(readStart()?.waiting?.machineId).toBe(oldMachine));
            }
            if (outcome === 'computer_unavailable') {
                const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
                const publishMachineChange = (machineId: string) => publishHomeAccountChangeWake(scope.serverId, {
                    t: 'account-change', changeKinds: ['machine'], entityIds: [machineId],
                }, 'socket');
                const readsBeforeUnrelatedMachine = pendingReads;
                await act(async () => {
                    publishMachineChange(newMachine);
                    await flushHookEffects();
                });
                expect(pendingReads).toBe(readsBeforeUnrelatedMachine);
                admittedComputerUnavailable = true;
                await act(async () => { publishMachineChange(oldMachine); });
            }
            if (outcome === 'computer_unavailable' || outcome === 'lost_acknowledgement') {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(
                    'session.pendingMessages.deliveryBlockedReasons.sessionNotStarted'));
                expect(readDraft()).toMatchObject({ input: firstText, launchUserAttemptId: expect.any(String) });
                expect(routeBoundary.replace).not.toHaveBeenCalled();
                expect(receiver.requests).toHaveLength(0);
                if (outcome === 'lost_acknowledgement') {
                    expect(withdrawRequests).toEqual([]);
                    return;
                }
            }
            if (outcome === 'resend_after_switch') {
                const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
                // The Home's conversion advances only the release Artifact's header revision.
                artifacts.replaceStoredRow({ ...releasedRow, headerVersion: 2, seq: 2 });
                accountModeChanged = true;
                await act(async () => { invalidateAccountEncryptionModeCache({ serverId: scope.serverId }); });
                await vi.waitFor(() => expect(readStart()?.resendRequired?.reason).toBe('account_encryption_changed'));
            }
            await vi.waitFor(() => expect(readStart()?.computers.find(({ key }) => key === newMachine)).toBeDefined());
            await screen.pressByTestIdAsync(outcome === 'delivery_unknown' || resends
                ? 'bot-draft-start-withdraw' : `bot-draft-start-use-${newMachine}`);
            if (delaysRead) {
                expect(withdrawRequests).toEqual([]);
                await act(async () => { initialRead.resolve(); });
            }
            if (outcome === 'read_failed') {
                await vi.waitFor(() => expect(modalBoundary.alert).toHaveBeenCalledWith(
                    'common.error', 'settingsPlugins.targetSelection.unreachableThisHome'));
                expect(withdrawRequests).toEqual([]);
                expect(readDraft()).toMatchObject({ input: firstText, selectedMachineId: oldMachine });
                expect(receiver.requests).toHaveLength(0);
                return;
            }
            await vi.waitFor(() => expect(withdrawRequests).toEqual([`/v2/sessions/${preparedId}/pending/${encodeURIComponent(first!.localId)}/withdraw`]));
            expect(readDraft()).toMatchObject({ input: firstText, selectedMachineId: oldMachine });
            expect(preparedBirths).toHaveLength(1);
            expect(receiver.requests).toHaveLength(0);
            expect(replacementTurns).toEqual([]);
            const readsBeforeWithdrawal = pendingReads;
            const withdrawnAttemptId = readDraft()?.launchUserAttemptId;
            await act(async () => { withdrawal.resolve(); });
            if (resends) {
                await vi.waitFor(() => expect(readDraft()?.launchUserAttemptId).toBeUndefined());
                expect(composerText(screen.root.findByType(AgentInput))).toBe(firstText);
                await vi.waitFor(() => expect(screen.root.findByType(AgentInput).props.isSendDisabled).not.toBe(true));
                await screen.pressByTestIdAsync('new-session-composer-send');
                await vi.waitFor(() => expect(admitted.length === 2 || screen.findByTestId('new-session-start-failure-details')).toBeTruthy());
                if (screen.findByTestId('new-session-start-failure-details')) {
                    await screen.pressByTestIdAsync('new-session-start-failure-details');
                    expect(modalBoundary.alert.mock.calls).toEqual([]);
                }
                expect(admitted).toMatchObject([
                    { sessionId: preparedId, content: first!.content },
                    { sessionId: replacementId, content: first!.content },
                ]);
                expect(preparedBirths).toHaveLength(2);
                expect(receiver.requests).toHaveLength(0);

                const { storage } = await import('@/sync/domains/state/storageStore');
                const { sync } = await import('@/sync/sync');
                const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
                const accountLifetime = captureActiveServerAccountScopeLifetime();
                if (!accountLifetime) throw new Error('Expected the reopened Home Account');
                await act(async () => {
                    await sync.fetchPendingMessages(replacementId, scope, undefined, {
                        reason: 'session_open', accountLifetime, invalidateSnapshot: true,
                    });
                });
                expect(storage.getState().sessionPending[replacementId]?.messages).toMatchObject([
                    { localId: admitted[1]!.localId, text: firstText },
                ]);
                return;
            }
            if (removes) {
                if (outcome === 'computer_unavailable') {
                    await vi.waitFor(() => expect(readDraft()).toMatchObject({
                        input: firstText, selectedMachineId: newMachine,
                    }));
                    expect(readDraft()?.launchUserAttemptId).toBeUndefined();
                    expect(composerText(screen.root.findByType(AgentInput))).toBe(firstText);
                    expect(receiver.requests).toHaveLength(0);
                    await screen.pressByTestIdAsync('new-session-composer-send');
                }
                await vi.waitFor(() => expect(sessionSpawnCalls()).toMatchObject([
                    { input: { executionTarget: { machineId: newMachine } } },
                ]));
                await vi.waitFor(() => expect(replacementTurns).toEqual([expect.objectContaining({ content: { t: 'plain',
                    v: expect.objectContaining({ role: 'user', content: { type: 'text', text: firstText } }) } })]));
                await flushHookEffects();
                expect(receiver.requests).toHaveLength(1);
                expect(sessionSpawnCalls()).toHaveLength(1);
                expect(replacementTurns).toHaveLength(1);
                expect(withdrawRequests).toHaveLength(1);
                expect(preparedBirths).toHaveLength(1);
                expect(admitted).toHaveLength(1);
                if (outcome === 'computer_unavailable') {
                    if (!withdrawnAttemptId) throw new Error('Expected the withdrawn draft attempt');
                    const { buildManualSessionCreationKey } = await import('@/sync/domains/session/spawn/manualSessionSpawnOperation');
                    expect(sessionSpawnCalls()[0]?.input.creationKey).not.toBe(buildManualSessionCreationKey(withdrawnAttemptId));
                }
            } else {
                await vi.waitFor(() => expect(modalBoundary.alert).toHaveBeenCalledWith(
                    'common.error', 'session.pendingMessages.errors.updateFailed'));
                await vi.waitFor(() => expect(pendingReads).toBeGreaterThan(readsBeforeWithdrawal));
                if (delivered) {
                    await vi.waitFor(() => expect(readStart()?.waiting).toBeUndefined());
                } else {
                    expect(readStart()?.waiting?.machineId).toBe(oldMachine);
                }
                expect(readDraft()).toMatchObject({ input: firstText, selectedMachineId: oldMachine });
                expect(composerText(screen.root.findByType(AgentInput))).toBe(firstText);
                expect(preparedBirths).toHaveLength(1);
                expect(admitted).toHaveLength(1);
                expect(receiver.requests).toHaveLength(0);
                expect(replacementTurns).toEqual([]);
            }
        } finally {
            initialRead.resolve();
            withdrawal.resolve();
            await screen.unmount();
        }
    });

    it('refuses captured Bot Instructions Send after the Account changes during ordinary launch custody', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('', { applyConnectionManager: true }));
        await waitForReceivedAccountSettings();
        routeBoundary.params = { machineId: 'machine-b', directory: '/workspace/project', spawnServerId: homeAScopeId };
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const { writeNewSessionDraftToRepository, readNewSessionDraftFromRepository } =
            await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: '', sessionName: 'Private A helper', initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true },
            promptStack: [{ id: 'session.instructions', ref: { kind: 'doc', serverId: homeAScopeId, artifactId: 'account-a-remit' },
                enabled: true, required: true, placement: 'system_append' }], instructionsDraft: null,
            selectedMachineId: 'machine-b', selectedPath: '/workspace/project', targetServerId: homeAScopeId,
            selectedProfileId: null, selectedSecretId: null, agentType: 'codex', backendTarget: { kind: 'backend', backendId: 'codex' },
            permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
        } });
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId });
        const releaseCustody = createDeferred<void>();
        let custodyReached = false;
        pendingSpawnCustodyLock = { wait: releaseCustody.promise, requested: () => { custodyReached = true; } };
        let send: Promise<void> | undefined;
        try {
            socketBoundary.emits.mockClear();
            await act(async () => { send = Promise.resolve(readProductionCreateAction(hook.getCurrent())({ initialMessage: 'skip' })); });
            await vi.waitFor(() => expect(custodyReached, JSON.stringify(modalBoundary.alert.mock.calls)).toBe(true));
            expect(sessionSpawnCalls()).toEqual([]);
            await act(async () => {
                const token = tokenFor('account-b');
                expect(await TokenStorage.setCredentialsForServerUrl(homeA.serverUrl, { serverId: homeAScopeId }, { token })).toBe(true);
                await sync!.switchServer({ token });
                (await import('@/sync/runtime/orchestration/appliedActiveServerRuntime')).publishAppliedActiveServerSnapshot(profiles.getActiveServerSnapshot());
            });
            await act(async () => { releaseCustody.resolve(); await send; });
            const spawns = sessionSpawnCalls();
            expect(spawns).toEqual([]);
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({
                sessionName: 'Private A helper', promptStack: [{ ref: { artifactId: 'account-a-remit' } }],
            });
        } finally {
            releaseCustody.resolve(); await send; pendingSpawnCustodyLock = null; await hook.unmount();
        }
    });

    it.each(['signed_out', 'other_home_focused'] as const)('admits the routed source Account rather than ambient focus when %s', async (sourceState) => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const { writeNewSessionDraftToRepository, readNewSessionDraftFromRepository } =
            await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: '', sessionName: 'Routed source helper', initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true },
            ...(sourceState === 'signed_out' ? { promptStack: [{ id: 'session.instructions',
                ref: { kind: 'doc', serverId: homeAScopeId, artifactId: 'source-a-remit' },
                enabled: true, required: true, placement: 'system_append' }] as const } : {}), instructionsDraft: null,
            selectedMachineId: 'machine-b', selectedPath: '/workspace/project', targetServerId: homeBScopeId,
            executionTarget: { kind: 'machine', target: { serverId: homeBScopeId, machineId: 'machine-b' } },
            selectedProfileId: null, selectedSecretId: null, agentType: 'codex', backendTarget: { kind: 'backend', backendId: 'codex' },
            permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
        } });
        routeBoundary.params = { draftServerId: homeAScopeId, draftAccountId: scope.accountId,
            machineId: 'machine-b', directory: '/workspace/project', spawnServerId: homeBScopeId };
        if (sourceState === 'other_home_focused') {
            const { syncSwitchServer } = await import('@/sync/sync');
            const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
            await act(async () => {
                await profiles.setActiveServerId(homeBScopeId, { scope: 'device' });
                await profiles.setActiveServerId(homeBScopeId, { scope: 'tab' });
                await syncSwitchServer(null);
                await restoreConnectionToActiveServer({ token: homeBToken });
            });
            await waitForReceivedAccountSettings();
        }
        const hook = await renderProductionCreateCaller({
            activeServerId: sourceState === 'other_home_focused' ? homeBScopeId : homeAScopeId,
            accountId: sourceState === 'other_home_focused' ? 'account-b' : scope.accountId,
            targetServerId: homeBScopeId, draftId,
        });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().botCreation?.nameStore.getPrompt()).toBe('Routed source helper'));
            await vi.waitFor(() => {
                const model = hook.getCurrent();
                expect(model.variant === 'simple' ? model.simpleProps.targetServerId : model.wizardProps.machine.serverId).toBe(homeBScopeId);
                expect(model.variant === 'simple' ? model.simpleProps.selectedMachineId : model.wizardProps.machine.selectedMachine?.id).toBe('machine-b');
            });
            const capturedSend = readProductionCreateAction(hook.getCurrent());
            socketBoundary.result = { type: 'pending', outcome: 'unknown', retryWithSameCreationKey: true };
            socketBoundary.emits.mockClear();
            await act(async () => {
                if (sourceState === 'signed_out') {
                    expect(await TokenStorage.removeCredentialsForServerUrl(homeA.serverUrl, { serverId: homeAScopeId })).toBe(true);
                    sync!.disconnectServer();
                    expect((await import('@/sync/domains/scope/activeServerAccountScope')).captureActiveServerAccountScopeLifetime()).toBeNull();
                }
                // The mounted source handler was captured before this React commit.
                await capturedSend({ initialMessage: 'skip' });
            });
            const spawns = sessionSpawnCalls();
            if (sourceState === 'signed_out') {
                expect(spawns).toEqual([]);
                // The page belongs to nobody by then: no dialog is left over it, and the draft below keeps everything.
                expect(modalBoundary.alert).not.toHaveBeenCalled();
            } else {
                expect(spawns).toHaveLength(1);
                expect(spawns[0]).toMatchObject({ serverUrl: homeB.serverUrl, token: homeBToken,
                    input: { title: 'Routed source helper', executionTarget: { serverId: homeBScopeId, machineId: 'machine-b' } } });
            }
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({ sessionName: 'Routed source helper',
                ...(sourceState === 'signed_out' ? { promptStack: [{ ref: { artifactId: 'source-a-remit' } }] } : {}) });
        } finally { await hook.unmount(); }
    });

    it('does not resurrect an authored temporary handoff after explicitly selecting Instructions', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        const { storeTempData } = await import('@/utils/sessions/tempDataStore');
        routeBoundary.params = { dataId: storeTempData({ instructionsDraft: { title: 'Old draft', markdown: 'Old unsaved body' } }) };
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const { writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: '', instructionsDraft: null, promptStack: [{ id: 'session.instructions',
                ref: { kind: 'doc', serverId: homeAScopeId, artifactId: 'saved-instructions' },
                enabled: true, required: true, placement: 'system_append' }],
            selectedMachineId: null, selectedPath: null, selectedProfileId: null, selectedSecretId: null,
            agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
        } });
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        try {
            expect(hook.getCurrent().instructionsCreation?.getDraft()).toBeNull();
            expect(hook.getCurrent().instructionsCreation?.markdownStore.getPrompt()).toBe('');
        } finally { await hook.unmount(); }
    });

    /** A one-byte package signed by a throwaway key that only this build trusts. */
    function signSourceRunner() {
        const archive = new Uint8Array([7]);
        const sha256 = createHash('sha256').update(archive).digest('hex');
        const name = 'happier-runner-v0.3.0-linux-x64.zip';
        const checksumsText = `${sha256}  ${name}\n# happier-artifact-v1 ${JSON.stringify({ name, sizeBytes: archive.byteLength,
            entries: [{ path: 'happier-runner', kind: 'file', sizeBytes: 1, mode: 0o755 }] })}\n`;
        const signer = createMinisignTestSigner({ keyIdByte: 7 });
        return { archive, sha256, checksumsText, signatureFile: signer.sign(checksumsText), publicKeyFile: signer.publicKeyFile.trimEnd() };
    }

    async function runTemporaryTeamModelJourney(journey: 'acquisition' | 'launch-inherited' | 'create-activation' | 'replace-closed-launch' | 'switch-agent' | 'remembered-control' | 'launch' | 'reopen' | 'resume' | 'refresh-selection' | 'run-refresh-selection' | 'empty-team-models' | 'incompatible-team-models' | 'managed-preset' | 'managed-preset-empty' | 'exact-projected-model' | 'retained-incompatible-direct' | 'run-agent-readiness') {
        const replaceClosedLaunch = journey === 'replace-closed-launch';
        const incompatibleDirect = journey === 'retained-incompatible-direct';
        const runReadinessCase = journey === 'run-agent-readiness';
        const exactProjectionCase = journey === 'exact-projected-model' || runReadinessCase;
        const managedPresetCase = journey === 'managed-preset' || journey === 'managed-preset-empty';
        const noSelectableTeamModels = journey === 'empty-team-models' || journey === 'incompatible-team-models' || journey === 'managed-preset-empty';
        const createsActivation = journey === 'create-activation';
        const sourceCase = journey !== 'acquisition' && !createsActivation && !replaceClosedLaunch;
        const inheritsModel = journey === 'launch-inherited';
        const launchCase = journey === 'launch' || inheritsModel || journey === 'reopen' || noSelectableTeamModels || incompatibleDirect;
        const retainedTeamSelection = journey === 'reopen' || incompatibleDirect || !sourceCase || managedPresetCase || noSelectableTeamModels;
        const resourceRevision = journey === 'resume' ? 0 : 7;
        if (launchCase || journey === 'resume' || runReadinessCase) socketBoundary.nativeSignInStatus = 'signedOut';
        if (runReadinessCase) socketBoundary.uninstalledAgentId = 'claude';
        // The first genuine Home baseline owns this preference. Re-publishing
        // changed bytes at the same Settings revision would correctly be ignored.
        const useEnhancedSessionWizard = !replaceClosedLaunch;
        accountHttpSettings = { useEnhancedSessionWizard };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(
            managedPresetCase || replaceClosedLaunch ? journey : launchCase ? 'team-launch-signed-out' : 'temporary-account-capture',
            { applyConnectionManager: true }));
        // Account replacement during first-use acquisition is independent of
        // cross-Home selection. Keep this journey on its initiating Home; the
        // borrowed-Home material preparation contract is covered separately.
        homeB = homeA;
        homeBScopeId = homeAScopeId;
        homeBToken = homeAToken;
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { buildServerFeaturesResponse } = await import('@/hooks/server/serverFeaturesTestUtils');
        await vi.waitFor(() => expect(storage.getState().settings.useEnhancedSessionWizard).toBe(useEnhancedSessionWizard));
        const [{ tryWriteServerEnabledBitInPlace}, { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION}] = await Promise.all([import('@happier-dev/protocol/features/serverEnabledBit'), import('@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1')]);
        const { bindHomeDomainActionHttpRequestV1 } = await import('@happier-dev/protocol/actions/homeDomainActionFamily');
        const { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, ConnectedAccountCatalogRowReadResponseV1Schema }
            = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
        const { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowReadResponseV1Schema, splitProviderSettingsV1 }
            = await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
        const { DEFAULT_PROVIDER_SETTINGS_V1 } = await import('@happier-dev/protocol/providers/settings/v1');
        const { projectProviderModelSourceStateV1 } = await import('@happier-dev/protocol/providers/binding-compatibility');
        const { teamCredentialDisplayNameFixture } = await import('@/dev/testkit/fixtures/teamFixtures');
        const { TeamsPageV1Schema, TeamCredentialResourceEntitledPageV1Schema, TeamCredentialResourceDiscoveryPageV1Schema,
            TeamCredentialResourceDiscoverInputV1Schema,
            TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1,
            NO_TEAM_CAPABILITIES_V1, resolveTeamAdmissionProjectionV1 } = await import('@happier-dev/protocol/teams');
        const { RunnerArtifactAvailabilityProjectionV1Schema } = await import('@happier-dev/protocol/ephemeralRunner/runnerArtifact');
        const { EPHEMERAL_RUNNER_ARTIFACTS_PATH_V1, EPHEMERAL_RUNNER_ACTIVATIONS_PATH_V1, EPHEMERAL_RUNNER_CREATOR_RECIPIENT_PATH_V1 } = await import('@happier-dev/protocol/ephemeralRunner/routes');
        const { writeNewSessionDraft, writeSessionDraftLocalSupplement } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { ACP_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowReadRequestV1Schema } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
        const scope = { serverId: homeBScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const activationId = replaceClosedLaunch ? crypto.randomUUID() : null;
        routeBoundary.params = { spawnServerId: homeBScopeId, draftServerId: homeBScopeId, draftAccountId: scope.accountId,
            backendTargetKey: 'agent:happier.agent.codex/codex',
            ...(exactProjectionCase ? { machineId: 'machine-b' } : {}) };
        writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: {
            ...(launchCase ? { selectedPath: '/workspace/project' } : {}),
            text: 'Prepare on the original target Account', authoring: { agentTarget: { kind: 'agent',
                identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, profileId: null,
                ...(managedPresetCase ? { modelSelection: { v: 2, updatedAt: 1, ref: {
                    source: 'team_resource', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5',
                    teamId: 'runner-team', resourceId: 'runner-resource', expectedResourceRevision: resourceRevision, deliveryMode: 'brokered',
                } } } : retainedTeamSelection ? { modelSelection: { v: 1, updatedAt: 1, ref: {
                    agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-5',
                } } } : {}),
                ...(activationId ? { temporaryComputerActivationRef: { v: 1, activationId, createdOnDeviceLabel: 'Creating device' } } : {}),
                executionTarget: sourceCase
                    ? { kind: 'machine', target: { serverId: homeBScopeId, machineId: 'machine-b' } }
                    : { kind: 'temporary_computer', serverId: homeBScopeId,
                        artifactTarget: 'linux-x64', workspace: { kind: 'choose_on_endpoint' } } },
        } });
        if (retainedTeamSelection) writeSessionDraftLocalSupplement({ scope, address: { kind: 'newSession', draftId },
            patch: { newSessionLocalState: { teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' },
                teamId: 'runner-team', resourceId: 'runner-resource', expectedResourceRevision: 7, deliveryMode: incompatibleDirect ? 'direct' : 'brokered' }] } } });
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        if (noSelectableTeamModels) {
            const persisted = readNewSessionDraftFromRepository({ scope, draftId });
            if (!persisted) throw new Error('Expected the Team-bound authoring draft');
            const { buildNewSessionAuthoringDraftFromPersistedDraft, buildNewSessionTempDataFromAuthoringDraft } =
                await import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters');
            const connectedServices = { v: 2 as const, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': { source: 'team_resource' as const,
                    resourceId: 'runner-resource', deliveryMode: 'brokered' as const },
            } };
            const temp = buildNewSessionTempDataFromAuthoringDraft({ machineId: 'machine-b', draft: {
                ...buildNewSessionAuthoringDraftFromPersistedDraft(persisted), connectedServices,
            } });
            writeNewSessionDraftToRepository({ scope, draftId, draft: { ...persisted,
                backendNewSessionOptionStateByTargetKey: temp.backendNewSessionOptionStateByTargetKey,
            } });
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.backendNewSessionOptionStateByTargetKey)
                .toEqual(temp.backendNewSessionOptionStateByTargetKey);
        }
        if (retainedTeamSelection) expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({
            modelSelection: { ref: { modelId: 'gpt-5' } },
            teamCredentialBindings: [{ teamId: 'runner-team', resourceId: 'runner-resource', expectedResourceRevision: 7 }],
        });
        const features = buildServerFeaturesResponse();
        for (const id of ['sessions.ephemeralRunner', 'sharing.session', 'teams', 'teams.credentialResources'] as const) {
            expect(tryWriteServerEnabledBitInPlace(features, id, true)).toBe(true);
        }
        if (sourceCase) expect(tryWriteServerEnabledBitInPlace(features, 'providers', true)).toBe(true);
        const teams = TeamsPageV1Schema.parse({ items: [{ id: 'runner-team', name: 'Runner team', description: null,
            logo: null, archivedAt: null, recovery: null, viewerRole: 'member', counts: null,
            capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true }, admission: resolveTeamAdmissionProjectionV1(),
            policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
                defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null } }], nextCursor: null });
        const entitled = TeamCredentialResourceEntitledPageV1Schema.parse({ resources: [{ id: 'runner-resource', teamId: 'runner-team',
            displayName: teamCredentialDisplayNameFixture('Runner model'), resourceRevision, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
            sessionUsePolicy: journey === 'launch' || inheritsModel || journey === 'run-refresh-selection' ? 'team_visibility_required' : 'personal_allowed',
            providerModels: [{ selection: { kind: 'team_credential_provider_model', resourceId: 'runner-resource', teamId: 'runner-team',
                expectedResourceRevision: resourceRevision, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5', deliveryMode: 'brokered' },
                descriptor: { id: 'gpt-5', name: 'GPT-5', ...(sourceCase ? { modelOptions: [{ id: 'reasoning_effort', name: 'Thinking',
                    type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] } : {}) },
                application: { agentTargetKey: 'agent:happier.agent.codex/codex',
                    implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' }, endpointTemplateId: 'responses', protocol: 'openai_responses' },
                compatibility: projectProviderModelSourceStateV1({ endpoint: { id: 'responses', protocol: 'openai-responses',
                    capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } } },
                    { id: 'gpt-5', name: 'GPT-5' }),
                sourceRevision: 'runner-source-7', availability: 'available' }], sourcePresentation: { kind: 'provider',
                provider: { identity: { pluginId: 'happier.provider.openai', localId: 'openai' }, definitionRevision: 1 } } }] });
        if (incompatibleDirect) {
            const resource = entitled.resources[0]!;
            resource.mayReceiveDirect = true;
            resource.directMaterialState = 'current';
            const row = resource.providerModels[0]!;
            row.selection.deliveryMode = 'direct';
            row.availability = 'policy_denied';
            row.deliveryUnavailableReason = 'provider_incompatible_with_agent';
        }
        if (noSelectableTeamModels) {
            if (journey === 'empty-team-models' || journey === 'managed-preset-empty') entitled.resources[0]!.providerModels = [];
            else {
                const row = entitled.resources[0]!.providerModels[0]!;
                row.availability = 'policy_denied';
                row.deliveryUnavailableReason = 'provider_incompatible_with_agent';
                row.compatibility = { ...row.compatibility!, result: {
                    status: 'incompatible', reasons: ['credential_transport_unavailable'],
                } };
            }
            entitled.resources[0]!.connectedServiceSelections = [{ source: 'team_resource',
                resourceId: 'runner-resource', deliveryMode: 'brokered' }];
        }
        if (sourceCase) {
            const { createProviderModelProjectionFixture } = await import('@/dev/testkit/harness/providerSettingsHarness');
            socketBoundary.providerProjection = createProviderModelProjectionFixture({
                agentTargetKey: 'agent:happier.agent.codex/codex', groups: [],
            });
        }
        if (exactProjectionCase) {
            const { BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS, BUNDLED_CANONICAL_AGENT_DECLARATIONS } =
                await import('@/agents/registry/generatedBundledPluginEntries');
            const { resolveMachineAgentTeamCredentialDemandV1 } = await import('@happier-dev/protocol/teams');
            const provider = Object.values(BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS).find(
                row => row.contributionKey === 'happier.provider.cliproxyapi/cliproxyapi',
            )!;
            const agent = BUNDLED_CANONICAL_AGENT_DECLARATIONS.codex;
            const inventoryCapabilities = { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } };
            const projection = PluginProjectionV2Schema.parse({
                v: 2, generation: 1,
                agentsById: {
                    codex: { id: 'codex', identity: agent.identity, providerRequirements: agent.providerRequirements,
                        ...(runReadinessCase ? { cli: agent.cli ?? undefined, capabilities: inventoryCapabilities } : {}) },
                    ...(runReadinessCase ? { claude: {
                        id: 'claude', identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude.identity,
                        cli: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude.cli ?? undefined, capabilities: inventoryCapabilities,
                    } } : {}),
                },
                settingsById: { 'settings-fixture': { id: 'settings-fixture', pluginId: 'example.settings', version: 1,
                    title: 'Machine settings fixture', scope: { kind: 'account' },
                    presentation: { sections: [], subagentSections: [] }, target: { kind: 'plugin' }, fields: [] } },
                familiesById: { providers: { family: 'providers', entriesById: { [provider.contributionKey]: {
                    id: provider.contributionKey, pluginId: 'happier.provider.cliproxyapi',
                    provenance: provider.provenance, sourceKind: 'path', definition: provider.definition,
                } } } },
            });
            socketBoundary.exactTeamProjection = buildDeferredDaemonProjectionSections(
                DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
                    projection, projectionDigest: 'c'.repeat(64) }),
            );
            expect(socketBoundary.exactTeamProjection.manifest.sections.settingsById).toBeDefined();
            const row = entitled.resources[0]!.providerModels[0]!;
            const demand = resolveMachineAgentTeamCredentialDemandV1(projection, row.selection.agentTargetKey);
            const applications = demand.applications.filter(candidate => 'implementationIdentity' in candidate);
            expect(applications).toHaveLength(1);
            row.application = applications[0]!;
            row.selection = { ...row.selection, modelId: 'muse-spark-1.3-contributor' };
            row.descriptor = { ...row.descriptor, id: row.selection.modelId, name: 'Muse Spark 1.3 Contributor' };
        }
        // D23: a Team choice never needs either member's experimental consent.
        const providerCatalog = splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog;
        const signedRunner = createsActivation ? signSourceRunner() : null;
        if (signedRunner) {
            vi.stubEnv('EXPO_PUBLIC_HAPPIER_SOURCE_RUNNER_PUBLIC_KEY', signedRunner.publicKeyFile);
            // The browser's private file system is the only place a download may land.
            Object.defineProperty(globalThis.navigator, 'storage', { configurable: true, value: { getDirectory: async () => ({
                getFileHandle: async () => ({ createWritable: async () => ({ write: async () => {}, close: async () => {} }),
                    getFile: async () => new File([signedRunner.archive], 'happier-runner.zip') }),
                removeEntry: async () => {},
            }) } });
            onTestFinished(() => { vi.unstubAllEnvs(); Reflect.deleteProperty(globalThis.navigator, 'storage'); });
        }
        const publication = RunnerArtifactAvailabilityProjectionV1Schema.parse({ status: 'available', artifacts: [{
            identity: { product: 'happier-runner', version: '0.3.0', target: 'linux-x64', sha256: signedRunner?.sha256 ?? 'a'.repeat(64) }, channel: 'stable',
            url: 'https://runner-publication.test/happier-runner-v0.3.0-linux-x64.zip',
            checksumsUrl: 'https://runner-publication.test/checksums.txt', checksumsSignatureUrl: 'https://runner-publication.test/checksums.txt.minisig2',
            sizeBytes: 1, entries: [{ path: 'happier-runner', kind: 'file', sizeBytes: 1, mode: 0o755 }] }] });
        const closed = activationId ? await (async () => {
            const [{ RunnerActivationProjectionV1Schema }, { encodeBase64 }] = await Promise.all([
                import('@happier-dev/protocol/ephemeralRunner/projection'), import('@/encryption/base64'),
            ]);
            return RunnerActivationProjectionV1Schema.parse({
                activationId, draftId, homeServerIdentityId: homeA.serverIdentityId, creatorAccountId: 'account-a', creatorTokenEpoch: 0,
                activationExpiresAt: null, workspace: { kind: 'choose_on_endpoint' }, sessionId: 'closed-session', machineId: 'closed-machine',
                activationSigningPublicKey: encodeBase64(runnerActivationKeyFixture().publicKey, 'base64url'), authoringCommitment: 'A'.repeat(43),
                artifact: publication.artifacts[0]!.identity,
                endpointFactsRecipient: { mode: 'plain', creatorAccountId: 'account-a' },
                state: 'closed', closeReason: 'revoked', claim: null, endpointFacts: null,
            });
        })() : null;
        const teamPath = bindHomeDomainActionHttpRequestV1('teams.list', {
            v: 1, scope: 'member', archived: 'active', limit: TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1,
        }).path;
        const resourcesPath = bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', { teamId: 'runner-team' }).path;
        const initiatingAccountReads: string[] = [];
        const activationEffects: string[] = [];
        const observedHomePaths = new Set<string>();
        let catalogRefreshGate: Promise<void> | null = null;
        let catalogReads = 0;
        let genericDiscoveryReads = 0;
        let releaseSelectionGates: (() => void) | null = null;
        sessionHttpBoundary = (url, init) => {
            const parsed = new URL(url);
            observedHomePaths.add(`${parsed.pathname}${parsed.search}`);
            // resumeSync's snapshot owner reads the active page and then the
            // ordinary page; use the canonical empty wire for those GETs.
            if ((init?.method ?? 'GET') === 'GET' && ['/v2/sessions', '/v2/sessions/active', '/v2/session-organization'].includes(parsed.pathname)) {
                return createEmptyAccountBootstrapHttpResponse(parsed.pathname, init);
            }
            if (parsed.pathname === '/v1/features' || parsed.pathname === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities, serverIdentity: { serverIdentityId: homeBScopeId }, accountStoredContentCompatibility: { v: 1,
                    minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                    currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                    declarationTransport: 'http-header-and-socket-auth-v1' } } });
            if (`${parsed.pathname}${parsed.search}` === teamPath) return Response.json(teams);
            if (parsed.pathname === '/v1/teams/get') return Response.json(teams.items[0]);
            if ([resourcesPath, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1].includes(`${parsed.pathname}${parsed.search}`)) {
                catalogReads++;
                const discovery = parsed.pathname === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1;
                const query = discovery ? TeamCredentialResourceDiscoverInputV1Schema.parse(
                    typeof init?.body === 'string' ? JSON.parse(init.body) : {},
                ) : null;
                const applications = query?.applications ?? (query?.application ? [query.application] : []);
                if (discovery && applications.length === 0) genericDiscoveryReads++;
                if (exactProjectionCase) {
                    if (applications.length === 0) return Response.json({ resources: [], nextCursor: null, failures: [] });
                    expect(query).toMatchObject({ executionMachineId: 'machine-b' });
                    expect(applications).toContainEqual(entitled.resources[0]!.providerModels[0]!.application);
                }
                const catalogResponse = () => Response.json(discovery
                    ? TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources: entitled.resources, nextCursor: null, failures: [],
                        ...(query?.applications ? { applicationPages: query.applications.map(() => ({ resources: entitled.resources, nextCursor: null })) } : {}) })
                    : entitled);
                return catalogRefreshGate
                    ? catalogRefreshGate.then(catalogResponse) : catalogResponse();
            }
            if (parsed.pathname === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 && (!init?.method || init.method === 'GET')) {
                return Response.json(ProviderConnectionsRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
                    content: { t: 'plain', v: providerCatalog } }));
            }
            if (parsed.pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
                return Response.json(ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
                    content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } }));
            }
            if (parsed.pathname === '/v2/account/settings' && (!init?.method || init.method === 'GET')) {
                // Background Settings refresh uses this same Home boundary;
                // it must retain the wizard preference selected for this flow.
                return Response.json({ content: { t: 'plain', v: { useEnhancedSessionWizard } }, version: 1 });
            }
            if (inheritsModel && parsed.pathname === PROJECT_ACCOUNT_ROWS_ROUTE_V1) {
                return Response.json(createPlainProjectAccountRowListFixture({}));
            }
            if (inheritsModel && parsed.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) {
                const { key } = ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (key.kind !== 'project-session-defaults') return Response.json({ status: 'absent' });
                const { kind: _kind, ...ref } = entitled.resources[0]!.providerModels[0]!.selection;
                const value = { modelByAgentTargetKey: { [ref.agentTargetKey]: { v: 2, updatedAt: 1, ref: { source: 'team_resource', ...ref } } } };
                return Response.json({ status: 'present', row: { key, revision: 1, content: { t: 'plain', v: { key, value } } } });
            }
            if (closed && (init?.method ?? 'GET') === 'GET'
                && parsed.pathname.startsWith(EPHEMERAL_RUNNER_ACTIVATIONS_PATH_V1)) return Response.json(closed);
            if (runReadinessCase && parsed.pathname === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json({ status: 'absent' });
            if (parsed.pathname === EPHEMERAL_RUNNER_ARTIFACTS_PATH_V1) return Response.json(publication);
            if (parsed.pathname === EPHEMERAL_RUNNER_CREATOR_RECIPIENT_PATH_V1) return Response.json({ mode: 'plain', creatorAccountId: 'account-a' });
            if (parsed.pathname === EPHEMERAL_RUNNER_ACTIVATIONS_PATH_V1) {
                if (init?.method === 'POST') activationEffects.push(typeof init.body === 'string' ? init.body : url);
                return Response.json({ error: 'not_found' }, { status: 404 });
            }
            // The Account encryption read is the currentness route since ecd312bfdae.
            if (parsed.pathname.startsWith('/v1/account/encryption') && parsed.origin === new URL(homeB.serverUrl).origin) {
                initiatingAccountReads.push(new Headers(init?.headers).get('authorization') ?? '');
            }
            return null;
        };
        // The Home's earlier public descriptor is persisted as well as cached.
        // Read this case's new HTTP response through the canonical refresh owner.
        const { resetServerFeaturesClientForTests, getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        resetServerFeaturesClientForTests();
        expect(await getServerFeaturesSnapshot({ serverId: homeBScopeId, force: true })).toMatchObject({
            status: 'ready', features: { features: { teams: { enabled: true } } },
        });
        if (replaceClosedLaunch) {
            const { NewSessionComposerCard } = await import('../components/NewSessionComposerCard');
            const send = vi.fn();
            const mounted: { launch?: ReturnType<typeof useTemporaryComputerLaunch>; props?: {
                canCreate: boolean; connectionStatus?: { text?: string } | null;
            } } = {};
            function SimpleComposer() {
                const model = useNewSessionScreenModel({ draftId });
                if (model.variant !== 'simple' || !model.temporaryComputerLaunch) throw new Error('Expected the simple composer with its launch input');
                mounted.props = model.simpleProps;
                mounted.launch = useTemporaryComputerLaunch(model.temporaryComputerLaunch.input);
                return <NewSessionComposerCard layout="embedded" panelProps={{ ...model.simpleProps, handleCreateSession: send }} />;
            }
            const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}><SimpleComposer /></InjectedAuthProvider>);
            try {
                await vi.waitFor(() => expect({ state: mounted.launch?.projection?.state, status: mounted.launch?.status })
                    .toEqual({ state: 'closed', status: 'failed' }));
                await vi.waitFor(() => expect(mounted.props?.canCreate, mounted.props?.connectionStatus?.text).toBe(true));
                expect(send).not.toHaveBeenCalled();
                await act(async () => { await mounted.launch?.replaceTerminal(); });
                await vi.waitFor(() => expect(send, 'replacement invokes the card Send').toHaveBeenCalled());
                await flushHookEffects();
                expect(send).toHaveBeenCalledTimes(1);
            } finally { await screen.unmount(); }
            return;
        }
        const checksums = createDeferred<Response>();
        let checksumRequested = false;
        const publicationFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
            const url = String(input);
            if (signedRunner) return new Response(url === publication.artifacts[0]!.checksumsUrl ? signedRunner.checksumsText
                : url === publication.artifacts[0]!.checksumsSignatureUrl ? signedRunner.signatureFile : signedRunner.archive);
            if (url === publication.artifacts[0]!.checksumsUrl) { checksumRequested = true; return checksums.promise; }
            // Both authenticated-publication reads must remain pending until
            // credential replacement. A failed signature response would settle
            // Promise.all before this test exercised the acquisition lifetime.
            if (url === publication.artifacts[0]!.checksumsSignatureUrl) return checksums.promise;
            return new Response('Unavailable publication', { status: 503 });
        });
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId,
            draftId, mountTemporaryController: !sourceCase,
            ...(inheritsModel ? { projectContext: { projectRef: { serverId: homeBScopeId, projectKey: 'team-model-project' } } } : {}) });
        let hookMounted = true;
        let sending: Promise<void> | undefined;
        const useLimaPreset = async () => {
            const { createManagedMachineSelectionDraft } = await import('@/sync/domains/state/newSessionManagedMachineDraft');
            const { storeTempData } = await import('@/utils/sessions/tempDataStore');
            const machine = machineHttpSnapshots.get(new URL(homeA.serverUrl).origin)?.[0];
            if (!machine?.installationId || !homeA.serverIdentityId) throw new Error('Expected preset Home and controller installation');
            const selection = createManagedMachineSelectionDraft({
                selection: { kind: 'preset', homeId: homeA.serverIdentityId, id: 'lima-preset', revision: 1 },
                receipt: {
                    launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1, name: 'Lima', choices: {} },
                    controller: { machineId: machine.id, installationId: machine.installationId },
                    optionStatus: 'current', prerequisites: [], billing: { location: 'local', stoppedBilling: 'not-billed' },
                    retentionCapabilities: { supportedIntents: ['stop', 'delete'] },
                    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                },
            });
            routeBoundary.params = { ...routeBoundary.params, dataId: storeTempData({ managedMachineSelection: selection }) };
            await hook.rerender();
            await vi.waitFor(() => expect(hook.getCurrent().managedMachineDraft?.selection).toEqual(selection));
        };
        try {
            if (runReadinessCase) {
                await hook.unmount();
                hookMounted = false;
                const { createSessionFixture } = await import('@/dev/testkit');
                const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
                const { useInputFieldOptions } = await import('@/components/sessions/actions/useInputFieldOptions');
                const action = getActionSpec('subagents.delegate.start');
                const agentField = action.inputHints?.fields.find(field => field.path === 'backendTargetKeys');
                const teamField = action.inputHints?.fields.find(field => field.path === 'teamCredentialModel');
                if (!agentField || !teamField) throw new Error('Expected Run Agent and Team model field hints');
                const sessionId = 'run-parent';
                await act(async () => { storage.getState().applySessions([createSessionFixture({
                    id: sessionId, serverId: homeBScopeId, metadata: { path: '/workspace', host: 'home-b-machine', machineId: 'machine-b' },
                })]); });
                const optionFields = await renderHook(({ selected }: { selected?: string }) => {
                    const fields = useInputFieldOptions({ enabled: true, serverId: homeBScopeId, machineId: 'machine-b', sessionId,
                        requests: [
                            { actionId: action.id, field: agentField },
                            ...(selected ? [{ actionId: action.id, field: teamField, draftInput: { backendTargetKeys: [selected] } }] : []),
                        ] });
                    return { agent: fields.state(agentField), team: fields.state(teamField) };
                }, { initialProps: {}, wrapper: ({ children }) => <InjectedAuthProvider credentials={{ token: homeBToken }}>{children}</InjectedAuthProvider> });
                try {
                    const codexKey = 'agent:happier.agent.codex/codex';
                    const claudeKey = 'agent:happier.agent.claude/claude';
                    await vi.waitFor(() => expect(optionFields.getCurrent().agent).toMatchObject({
                        status: 'ready', options: expect.arrayContaining([expect.objectContaining({ value: codexKey }),
                            expect.objectContaining({ value: claudeKey })]),
                    }));
                    const agents = optionFields.getCurrent().agent.options;
                    expect(agents.find(choice => choice.value === claudeKey),
                        `Expected Claude disabled after native probes: ${socketBoundary.runReadinessProbeCount}`).toMatchObject({
                        disabled: true, description: 'machineAgents.notInstalled',
                    });
                    const codex = agents.find(choice => choice.value === codexKey);
                    expect(codex).toMatchObject({ description: 'machineAgents.needsSignIn' });
                    if (!codex || typeof codex.value !== 'string' || codex.disabled) {
                        throw new Error('Expected the signed-out Codex to allow a Team credential');
                    }
                    await optionFields.rerender({ selected: codex.value });
                    await vi.waitFor(() => expect(optionFields.getCurrent().team).toMatchObject({
                        status: 'ready', options: expect.arrayContaining([expect.objectContaining({
                            label: expect.stringContaining('Muse Spark 1.3 Contributor'),
                        })]),
                    }));
                } finally { await optionFields.unmount(); }
                return;
            }
            if (exactProjectionCase) {
                await vi.waitFor(() => {
                    const model = hook.getCurrent();
                    if (model.variant !== 'wizard') throw new Error('Expected the production composer');
                    expect(model.wizardProps.agent.teamCredentialResources?.flatMap(row => row.providerModels))
                        .toMatchObject([{ selection: { modelId: 'muse-spark-1.3-contributor', deliveryMode: 'brokered' } }]);
                });
                return;
            }
            await vi.waitFor(() => {
                const model = hook.getCurrent();
                expect(model.variant).toBe('wizard');
                if (model.variant === 'wizard') expect(model.wizardProps.agent.teamCredentialResources, JSON.stringify({
                    observedHomePaths: [...observedHomePaths], teamPath, resourcesPath,
                })).toHaveLength(1);
            });
            await vi.waitFor(() => {
                const model = hook.getCurrent();
                if (model.variant !== 'wizard') throw new Error('Expected the production Agent selector');
                expect(model.wizardProps.agent.agentPickerSelectedOptionId).toBe('agent:happier.agent.codex/codex');
            });
            if (incompatibleDirect) {
                await vi.waitFor(() => {
                    const model = hook.getCurrent();
                    if (model.variant !== 'wizard') throw new Error('Expected composer');
                    expect(model.wizardProps.footer.canCreate).toBe(false);
                    expect(model.wizardProps.footer.connectionStatus?.text).toContain('session.providerBinding.modelIncompatibleWithAgent');
                    expect(model.wizardProps.footer.connectionStatus?.action?.label).toBe('session.providerBinding.chooseModelAction');
                });
                const model = hook.getCurrent();
                if (model.variant !== 'wizard') throw new Error('Expected composer');
                await act(async () => { model.wizardProps.footer.connectionStatus?.action?.onPress(); });
                const recovered = hook.getCurrent();
                if (recovered.variant !== 'wizard') throw new Error('Expected composer');
                expect(recovered.wizardProps.footer.composerPickerRequest?.kind).toBe('model');
                expect(sessionSpawnCalls()).toHaveLength(0);
                return;
            }
            if (noSelectableTeamModels) {
                if (managedPresetCase) await useLimaPreset();
                await vi.waitFor(() => {
                    const model = hook.getCurrent();
                    if (model.variant !== 'wizard') throw new Error('Expected the production composer');
                    expect(model.wizardProps.agent.teamCredentialResourceStatusByKey?.get('runner-team:runner-resource')?.kind).toBe('current');
                    expect(model.wizardProps.agent.selectedTeamCredentialModel).toBeNull();
                    expect(model.wizardProps.footer.canCreate).toBe(false);
                    if (managedPresetCase) {
                        expect(model.wizardProps.agent.teamCredentialResources?.[0]?.providerModels).toEqual([]);
                        expect(model.wizardProps.footer.connectionStatus?.text).toBeTruthy();
                    } else if (journey === 'incompatible-team-models') {
                        expect(model.wizardProps.footer.connectionStatus?.text).toContain('session.providerBinding.modelIncompatibleWithAgent');
                        expect(model.wizardProps.footer.connectionStatus?.action?.label).toBe('session.providerBinding.chooseModelAction');
                    } else {
                        expect(model.wizardProps.agent.teamCredentialResources?.[0]).toMatchObject({
                            readiness: { kind: 'broker_unavailable', reason: 'catalog_empty' },
                            recoveryAction: 'retry',
                            providerModels: [],
                        });
                        expect(model.wizardProps.footer.connectionStatus?.text)
                            .toBe('teams.credentials.errors.brokerUnavailable');
                    }
                });
                expect(sessionSpawnCalls()).toHaveLength(0);
                return;
            }
            if (journey === 'resume') {
                for (const reason of ['manual', 'server-reachable', 'server-reachable'] as const) {
                    await act(async () => { await sync.resumeSync(reason); });
                    await vi.waitFor(() => {
                        const model = hook.getCurrent();
                        if (model.variant !== 'wizard') throw new Error('Expected the production model selector');
                        expect((model.wizardProps.agent.teamCredentialResourceStatusByKey?.get('runner-team:runner-resource')?.kind === 'current')).toBe(true);
                    });
                }
            }
            // First-use acquisition has no worker to confirm a new Team
            // choice. Reopen its retained choice through the ordinary draft
            // reader; worker-backed source selection is covered below.
            if (journey === 'refresh-selection' || journey === 'run-refresh-selection') {
                const catalog = createDeferred<void>();
                releaseSelectionGates = () => { catalogRefreshGate = null; catalog.resolve(); };
                const model = hook.getCurrent();
                if (model.variant !== 'wizard') throw new Error('Expected the production model selector');
                expect((model.wizardProps.agent.teamCredentialResourceStatusByKey?.get('runner-team:runner-resource')?.kind === 'current')).toBe(true);
                const { useExecutionRunTeamCredentialModel } = await import('@/components/sessions/runs/launcher/useExecutionRunTeamCredentialModel');
                const run = journey === 'run-refresh-selection' ? await renderHook(() => {
                    const [actionInput, setActionInput] = React.useState<Record<string, unknown>>({});
                    return { actionInput, ...useExecutionRunTeamCredentialModel({ sessionId: 'session-run', serverId: homeBScopeId, machineId: 'machine-b',
                        hasBackendChoices: true, modelAgentTargetKey: 'agent:happier.agent.codex/codex', actionInput, setActionInput }) };
                }) : null;
                try {
                    if (run) await vi.waitFor(() => expect((run.getCurrent().pickerProps.teamCredentialResourceStatusByKey?.get('runner-team:runner-resource')?.kind === 'current')).toBe(true));
                    let selecting!: Promise<void>;
                    await act(async () => {
                        selecting = Promise.resolve((run?.getCurrent().pickerProps.onSelectTeamCredentialModel
                            ?? model.wizardProps.agent.onSelectTeamCredentialModel)(entitled.resources[0]!.providerModels[0]!.selection));
                    });
                    await act(async () => { await selecting; });
                    if (run) {
                        // The choice alone brings the Home's required consent for this Session.
                        expect(run.getCurrent().actionInput.teamCredentialSessionBindingConsent).toEqual({ v: 1, sessionId: 'session-run',
                            teamId: 'runner-team', resourceId: 'runner-resource', expectedResourceRevision: 7 });
                        expect(modalBoundary.confirm).not.toHaveBeenCalled();
                    }
                    catalogRefreshGate = catalog.promise;
                    if (run) {
                        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                        await act(async () => { publishHomeAccountChange(homeBScopeId); });
                    } else {
                        const detail = model.wizardProps.agent.agentPickerOptions
                            .find(option => option.id === 'agent:happier.agent.codex/codex')
                            ?.renderDetailContent?.({ onRequestClose: () => {} });
                        type EngineDetailProps = React.ComponentProps<typeof import('@/components/sessions/new/components/NewSessionEngineOptionDetail').NewSessionEngineOptionDetail>;
                        if (!React.isValidElement<EngineDetailProps>(detail)) throw new Error('Expected production engine detail');
                        const readsBeforeRefresh = catalogReads;
                        entitled.resources[0]!.displayName = teamCredentialDisplayNameFixture('Refreshed Runner model');
                        await act(async () => { detail.props.refreshProbe?.onRefresh?.(); });
                        await vi.waitFor(() => expect(catalogReads).toBeGreaterThan(readsBeforeRefresh));
                    }
                    const refreshing = hook.getCurrent();
                    if (refreshing.variant !== 'wizard') throw new Error('Expected the production model selector');
                    expect((refreshing.wizardProps.agent.teamCredentialResourceStatusByKey?.get('runner-team:runner-resource')?.kind === 'current')).toBe(true);
                    const selected = hook.getCurrent();
                    if (selected.variant !== 'wizard') throw new Error('Expected the production model selector');
                    expect(run ? run.getCurrent().selected : selected.wizardProps.agent.selectedTeamCredentialModel)
                        .toEqual(entitled.resources[0]!.providerModels[0]!.selection);
                    if (run) expect(run.getCurrent().available).toBe(false); // Selection is retained; launch still needs a current catalog.
                    catalogRefreshGate = null;
                    await act(async () => { catalog.resolve(); });
                    await vi.waitFor(() => {
                        if (run) expect(run.getCurrent().available).toBe(true);
                        const refreshed = hook.getCurrent();
                        if (refreshed.variant !== 'wizard') throw new Error('Expected the production model selector');
                        expect((refreshed.wizardProps.agent.teamCredentialResourceStatusByKey?.get('runner-team:runner-resource')?.kind === 'current')).toBe(true);
                        if (!run) expect(refreshed.wizardProps.agent.teamCredentialResources?.[0]?.displayName)
                            .toEqual(teamCredentialDisplayNameFixture('Refreshed Runner model'));
                    });
                } finally { await run?.unmount(); }
                if (!run) {
                    await hook.unmount();
                    hookMounted = false;
                    const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
                    expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({
                        modelSelection: { ref: { modelId: 'gpt-5' } },
                        teamCredentialBindings: [{ teamId: 'runner-team', resourceId: 'runner-resource', expectedResourceRevision: 7 }],
                    });
                }
                return;
            }
            if (!retainedTeamSelection && !inheritsModel) await act(async () => {
                const model = hook.getCurrent();
                if (model.variant !== 'wizard') throw new Error('Expected the production model selector');
                await model.wizardProps.agent.onSelectTeamCredentialModel(entitled.resources[0]!.providerModels[0]!.selection);
            });
            // Finish public selection and its background projections before
            // observing the distinct Send → preparation HTTP phase.
            await hook.rerender();
            if (sourceCase) {
                await vi.waitFor(() => {
                    const selected = hook.getCurrent();
                    if (selected.variant !== 'wizard') throw new Error('Expected the production Agent selector');
                    const retained = readNewSessionDraftFromRepository({ scope, draftId });
                    expect(selected.wizardProps.agent.selectedTeamCredentialModel, JSON.stringify({
                        modelSelection: retained?.modelSelection, teamCredentialBindings: retained?.teamCredentialBindings,
                        status: selected.wizardProps.agent.teamCredentialResourceStatusByKey?.get('runner-team:runner-resource'),
                        connectionStatus: selected.wizardProps.footer.connectionStatus,
                    })).toEqual(entitled.resources[0]!.providerModels[0]!.selection);
                });
                const selected = hook.getCurrent();
                if (selected.variant !== 'wizard') throw new Error('Expected the production Agent selector');
                if (managedPresetCase) {
                    const { getTeamCredentialResourceCatalogSnapshot } = await import('@/sync/store/teams/teamsSnapshots');
                    const address = { serverId: scope.serverId, teamId: 'runner-team' };
                    const genericCatalog = getTeamCredentialResourceCatalogSnapshot(scope, address);
                    expect(genericCatalog).toMatchObject({ selectionCurrent: true, data: [{ id: 'runner-resource' }] });
                    expect(genericDiscoveryReads).toBe(0);
                    await useLimaPreset();
                    await vi.waitFor(() => {
                        const presetModel = hook.getCurrent();
                        if (presetModel.variant !== 'wizard') throw new Error('Expected the production Agent selector');
                        expect(presetModel.wizardProps.agent.selectedTeamCredentialModel).toEqual(entitled.resources[0]!.providerModels[0]!.selection);
                        expect(presetModel.wizardProps.agent.teamCredentialResources?.flatMap(resource => resource.providerModels.map(row => row.selection)))
                            .toContainEqual(entitled.resources[0]!.providerModels[0]!.selection);
                    });
                    expect(getTeamCredentialResourceCatalogSnapshot(scope, address)).toBe(genericCatalog);
                    expect(genericDiscoveryReads).toBe(0);
                    expect(sessionSpawnCalls()).toHaveLength(0);
                    return;
                }
                if (journey === 'resume') return;
                if (journey === 'launch' || journey === 'remembered-control') {
                    const detail = selected.wizardProps.agent.agentPickerOptions
                        .find(option => option.id === 'agent:happier.agent.codex/codex')?.renderDetailContent;
                    if (!detail) throw new Error('Expected the production engine detail renderer');
                    const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials: { token: homeAToken },
                        children: detail({ onRequestClose: () => {} }) }));
                    try {
                        const low = screen.root.findAllByProps({ testID: 'model-picker-overlay-selected-option-control-option:reasoning_effort:low' })
                            .find(node => typeof node.props.onPress === 'function');
                        if (!low) throw new Error('Expected the real selected Team reasoning control');
                        await act(async () => { low.props.onPress(); });
                        const updated = hook.getCurrent();
                        if (updated.variant !== 'wizard') throw new Error('Expected the production Agent selector');
                        expect(updated.wizardProps.agent.acpConfigOptionOverrides?.overrides.reasoning_effort?.value).toBe('low');
                        expect(updated.wizardProps.agent.selectedTeamCredentialModel).toEqual(entitled.resources[0]!.providerModels[0]!.selection);
                    } finally { await screen.unmount(); }
                }
                if (launchCase) {
                    const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
                    const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
                    await vi.waitFor(() => {
                        const model = hook.getCurrent();
                        if (model.variant !== 'wizard') throw new Error('Expected the production composer');
                        const nativeAgent = machineAgentInventoryStore.read(serverAccountScopedResourceKey(scope, 'machine-agents', 'machine-b'))
                            .agents.find(agent => agent.agentId === 'codex');
                        expect(nativeAgent?.signIn.native?.status).toBe('signedOut');
                        expect(model.wizardProps.footer.canCreate, JSON.stringify(model.wizardProps.footer.connectionStatus)).toBe(true);
                    });
                    socketBoundary.result = { type: 'pending', outcome: 'unknown', retryWithSameCreationKey: true };
                    socketBoundary.emits.mockClear();
                    await act(async () => { await readProductionCreateAction(hook.getCurrent())({ initialMessage: 'skip' }); });
                    expect(sessionSpawnCalls()).toHaveLength(1);
                    expect(sessionSpawnCalls()[0]).toMatchObject({ input: {
                        ...(inheritsModel ? {} : { teamCredentialBindings: [{ resourceId: 'runner-resource', deliveryMode: 'brokered',
                            teamId: 'runner-team', expectedResourceRevision: 7, slot: { kind: 'provider_model' } }] }),
                        ...(journey === 'launch' ? { configuration: {
                            options: { reasoning_effort: { value: 'low' } },
                        } } : {}),
                        ...(journey === 'launch' || inheritsModel ? { primaryTeamId: 'runner-team', initialAccess: { grants: [{
                            subject: { kind: 'team', teamId: 'runner-team' }, accessLevel: 'view', canApprovePermissions: false }] } } : {}),
                    } });
                    expect(modalBoundary.confirm).not.toHaveBeenCalled();
                    return;
                }
                if (journey === 'remembered-control') {
                    // Unmount flushes the real remembered-selection debounce while
                    // the initiating Account remains current; no fake timer or owner stub.
                    await hook.unmount();
                    hookMounted = false;
                    expect(Object.values(storage.getState().authoringMemory.currentRememberedEngineSelectionsByScopeV1 ?? {})
                        .some(selection => selection.modelSelection?.ref.modelId === 'gpt-5')).toBe(false);
                    return;
                }
                await act(async () => { selected.wizardProps.agent.setAgentType('claude'); });
                await vi.waitFor(() => {
                    const changed = hook.getCurrent();
                    if (changed.variant !== 'wizard') throw new Error('Expected the production Agent selector');
                    expect(changed.wizardProps.agent.agentType).toBe('claude');
                    expect(changed.wizardProps.agent.selectedTeamCredentialModel).toBeNull();
                });
                const changed = hook.getCurrent();
                if (changed.variant !== 'wizard') throw new Error('Expected the production Agent selector');
                await act(async () => { changed.wizardProps.agent.setAgentType('codex'); });
                await vi.waitFor(() => {
                    const returned = hook.getCurrent();
                    if (returned.variant !== 'wizard') throw new Error('Expected the production Agent selector');
                    expect(returned.wizardProps.agent.agentType).toBe('codex');
                    expect(returned.wizardProps.agent.selectedTeamCredentialModel).toBeNull();
                    expect(returned.wizardProps.agent.modelSelection?.ref.modelId).not.toBe('gpt-5');
                });
                return;
            }
            await vi.waitFor(() => {
                const model = hook.getCurrent();
                const composer = model.variant === 'wizard' ? model.wizardProps.footer : model.simpleProps;
                expect(composer.canCreate, JSON.stringify({ connectionStatus: composer.connectionStatus,
                    statusBadges: composer.statusBadges })).toBe(true);
            });
            initiatingAccountReads.length = 0;
            await act(async () => { sending = Promise.resolve(readProductionCreateAction(hook.getCurrent())({ initialMessage: 'send',
                afterCreated: async () => undefined, temporaryComputerSubmission: {
                    composer: { revision: 1, ref: { kind: 'newSession', instanceId: draftId }, text: 'Prepare on the original target Account',
                        references: [], attachments: [], layout: 'wrap', capabilities: { text: true, references: true, attachments: true, submit: true },
                        state: { focused: false, editable: true, submittable: true, submitting: false, running: false } },
                    reviewComments: null, attachmentDrafts: [], attachmentDestination: { uploadLocation: 'workspace',
                        workspaceRelativeDir: '.happier/attachments', vcsIgnoreStrategy: 'none', vcsIgnoreWritesEnabled: false }, maxFileBytes: 1_000_000,
                } })); });
            if (createsActivation) {
                // The Home's refusal ends this slice; what matters is that the person's launch reached it.
                await vi.waitFor(() => expect(activationEffects, JSON.stringify(modalBoundary.alert.mock.calls)).toHaveLength(1));
                await sending;
                expect(JSON.parse(activationEffects[0]!)).toMatchObject({ draftId, workspace: { kind: 'choose_on_endpoint' } });
                return;
            }
            await vi.waitFor(() => expect(checksumRequested, JSON.stringify(modalBoundary.alert.mock.calls)).toBe(true));
            const capturedBeforeAcquisition = [...initiatingAccountReads];
            await TokenStorage.setCredentialsForServerUrl(homeB.serverUrl, { serverId: homeBScopeId }, { token: `${homeBToken}-replacement` });
            checksums.resolve(new Response('Unavailable publication', { status: 503 }));
            await sending;
            expect(capturedBeforeAcquisition).toContain(`Bearer ${homeBToken}`);
            expect(activationEffects).toEqual([]);
        } catch (error) {
            const { getCachedServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            const { readServerEnabledBit } = await import('@happier-dev/protocol/features/serverEnabledBit');
            const observed = getCachedServerFeaturesSnapshot({ serverId: homeBScopeId });
            const controller = hook.getCurrent().temporaryComputerLaunch?.controlRef.current;
            console.error('Temporary first-use fixture admission', {
                targetHome: homeBScopeId,
                launchStatus: controller?.status,
                launchError: controller?.error instanceof Error
                    ? { name: controller.error.name, message: controller.error.message }
                    : controller?.error,
                alertStacks: modalBoundary.alertStacks,
                featureSnapshot: observed?.status === 'ready' ? {
                    status: observed.status,
                    teams: readServerEnabledBit(observed.features, 'teams'),
                    credentialResources: readServerEnabledBit(observed.features, 'teams.credentialResources'),
                    runner: readServerEnabledBit(observed.features, 'sessions.ephemeralRunner'),
                } : observed,
                requests: socketBoundary.fetches.mock.calls.map(([url, method]) => ({ url, method }))
                    .filter(request => /\/features|\/teams|\/entity-rows|\/encryption|\/ephemeral-runners/.test(request.url)),
            });
            throw error;
        } finally {
            releaseSelectionGates?.();
            checksums.resolve(new Response('Unavailable publication', { status: 503 }));
            await sending?.catch(() => undefined);
            if (hookMounted) await hook.unmount();
            publicationFetch.mockRestore();
        }
    }

    it('carries App Run Agent readiness and Team options from the selected Session Machine', async () => {
        await runTemporaryTeamModelJourney('run-agent-readiness');
    });

    it('explains a hydrated incompatible Direct model and offers Choose model', async () => {
        await runTemporaryTeamModelJourney('retained-incompatible-direct');
    });

    it('asks the Home for a temporary computer although no folder is known yet', async () => {
        await runTemporaryTeamModelJourney('create-activation');
    });

    it('captures the initiating target Account before temporary artifact acquisition can outlive its credential', async () => {
        await runTemporaryTeamModelJourney('acquisition');
    });

    it('offers the exact Machine Team model when independent composer settings cannot load', async () => {
        await runTemporaryTeamModelJourney('exact-projected-model');
    });

    it('retires a selected Team model when changing Agent without restoring its tuple as native on return', async () => {
        await runTemporaryTeamModelJourney('switch-agent');
    });

    it('does not remember selected Team reasoning as a native Account model tuple', async () => {
        await runTemporaryTeamModelJourney('remembered-control');
    });

    it('submits the chosen Team model and effort from New Session without native Agent sign-in', async () => {
        await runTemporaryTeamModelJourney('launch');
    });

    it('makes the Team of a Project default model primary when nothing is shared yet', async () => {
        await runTemporaryTeamModelJourney('launch-inherited');
    });

    it('keeps the selected Team brokered model when the picker returns a pre-allocation Lima preset', async () => {
        await runTemporaryTeamModelJourney('managed-preset');
    });

    it('keeps Send disabled for a Lima preset when the Team offers no eligible model', async () => {
        await runTemporaryTeamModelJourney('managed-preset-empty');
    });

    it('disables Send with a reason when the selected Team credential has no selectable models', async () => {
        await runTemporaryTeamModelJourney('empty-team-models');
    });

    it('disables Send when every Team model is incompatible with the execution Machine', async () => {
        await runTemporaryTeamModelJourney('incompatible-team-models');
    });

    it('keeps the Team catalog selectable after repeated same-Home resume refreshes', async () => {
        await runTemporaryTeamModelJourney('resume');
    });

    it('keeps a reopened Team source in the New Session submit instead of its native backing model', async () => {
        await runTemporaryTeamModelJourney('reopen');
    });

    it('applies a current Team row when a Home catalog refresh overlaps worker confirmation', async () => {
        await runTemporaryTeamModelJourney('refresh-selection');
    });

    it('retains a Run Team model selected during catalog revalidation without admitting launch early', async () => {
        await runTemporaryTeamModelJourney('run-refresh-selection');
    });

    it.each(['ordinary', 'temporary', 'referenced'] as const)(
        'observes runner activations only for a Temporary computer launch on New Session entry (%s)',
        async (draftKind) => {
            const draftId = crypto.randomUUID();
            const activationId = crypto.randomUUID();
            const requests: string[] = [];
            const activationPath = '/v1/ephemeral-runners/activations';
            const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
            const features = createRootLayoutFeaturesResponse({
                features: { sessions: { ephemeralRunner: { enabled: draftKind === 'ordinary' } } },
            });
            sessionHttpBoundary = async (url) => {
                const { pathname, search } = new URL(url);
                if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
                    return Response.json(features);
                }
                if (pathname === activationPath || pathname.startsWith(activationPath + '/')) {
                    requests.push(pathname + search);
                    return Response.json({ error: 'not_found' }, { status: 404 });
                }
                return null;
            };
            ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`entry-activation-${draftKind}`));
            routeBoundary.params = { spawnServerId: homeAScopeId };
            const { writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
            const writeTemporaryDraft = () => {
                writeNewSessionDraft({
                    scope: { serverId: homeAScopeId, accountId: 'account-a' },
                    draftId,
                    patch: {
                        text: 'Recover a waiting request',
                        authoring: {
                            executionTarget: {
                                kind: 'temporary_computer',
                                serverId: homeAScopeId,
                                artifactTarget: 'darwin-arm64',
                                workspace: { kind: 'choose_on_endpoint' },
                            },
                            ...(draftKind === 'referenced' ? {
                                temporaryComputerActivationRef: { v: 1, activationId, createdOnDeviceLabel: 'Creating device' },
                            } : {}),
                        },
                    },
                    materializationIntent: 'userEdit',
                });
            };
            if (draftKind === 'referenced') writeTemporaryDraft();

            const hook = await renderProductionCreateCaller({
                activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId, mountTemporaryController: true,
            });
            try {
                await flushHookEffects();
                if (draftKind === 'temporary') {
                    expect(requests).toEqual([]);
                    await act(async () => { writeTemporaryDraft(); });
                    await vi.waitFor(() => expect(requests).toContain(`${activationPath}?draftId=${draftId}`));
                }
                const expected = draftKind === 'ordinary' ? [] : draftKind === 'temporary'
                    ? [`${activationPath}?draftId=${draftId}`]
                    : [`${activationPath}/${activationId}`];
                expect(requests).toEqual(expected);
            } finally {
                await hook.unmount();
            }
        },
    );

    it('runs the simple composer Send once when a closed Temporary computer launch is replaced', async () => {
        await runTemporaryTeamModelJourney('replace-closed-launch');
    });

    it('reopens a Temporary computer draft without selecting or dispatching to an available Machine', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        routeBoundary.params = {};
        const draftId = crypto.randomUUID();
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const executionTarget = {
            kind: 'temporary_computer',
            serverId: homeAScopeId,
            artifactTarget: 'darwin-arm64',
            workspace: { kind: 'choose_on_endpoint' },
        } as const;
        const temporaryComputerActivationRef = {
            v: 1,
            activationId: '1d79cf10-cabc-4132-a8b8-bafaa7d60b2e',
            createdOnDeviceLabel: 'Creating device',
        } as const;
        const { writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        writeNewSessionDraft({
            scope,
            draftId,
            patch: {
                text: 'Preserve this waiting request',
                authoring: { executionTarget, temporaryComputerActivationRef, directory: '/retained-directory' },
            },
            materializationIntent: 'userEdit',
        });
        const hook = await renderProductionCreateCaller({
            activeServerId: homeAScopeId,
            targetServerId: homeAScopeId,
            draftId,
        });
        try {
            const model = hook.getCurrent();
            if (model.variant !== 'simple') throw new Error('Expected simple creator fixture');
            expect(model.simpleProps.canCreate).toBe(false);
            expect(model.simpleProps.selectedPath).toBe('/retained-directory');
            socketBoundary.emits.mockClear();
            await act(async () => { await readProductionCreateAction(hook.getCurrent())({ initialMessage: 'skip' }); });
            expect(socketBoundary.emits).not.toHaveBeenCalled();
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({
                executionTarget,
                temporaryComputerActivationRef,
                selectedMachineId: null,
                selectedPath: '/retained-directory',
            });
        } finally {
            await hook.unmount();
        }
    });

    it('does not observe an active-Home activation reference through a different target Home', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await act(async () => { await arrangeHomeB(); });
        routeBoundary.params = {};
        const draftId = crypto.randomUUID();
        const sourceScope = { serverId: homeAScopeId, accountId: 'account-a' };
        const { writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        writeNewSessionDraft({
            scope: sourceScope,
            draftId,
            patch: {
                text: 'Move this request before activation',
                authoring: {
                    executionTarget: {
                        kind: 'temporary_computer',
                        serverId: homeBScopeId,
                        artifactTarget: 'darwin-arm64',
                        workspace: { kind: 'choose_on_endpoint' },
                    },
                    temporaryComputerActivationRef: {
                        v: 1,
                        activationId: '2d79cf10-cabc-4132-a8b8-bafaa7d60b2e',
                        createdOnDeviceLabel: 'Wrong Home',
                    },
                },
            },
            materializationIntent: 'userEdit',
        });

        const hook = await renderProductionCreateCaller({
            activeServerId: homeAScopeId,
            targetServerId: homeBScopeId,
            draftId,
        });
        try {
            // The model renders for target Home B. (Its former launchOverlay check only ever saw the retired
            // access screen; whether B's launch should see Home A's activation reference is the multi-Home owner's.)
            expect(hook.getCurrent().variant).toBe('simple');
        } finally {
            await hook.unmount();
        }
    });

    it('adopts two Homes and keeps explicit B creation scoped across A to B to A focus and reconnect', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        const focusBefore = profiles.getActiveServerSnapshot();
        const groupsBefore = profiles.loadHomeViewState()?.groups;
        await act(async () => { await arrangeHomeB(); });
        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverId: focusBefore.serverId,
            serverUrl: focusBefore.serverUrl,
        });
        expect(profiles.loadHomeViewState()?.groups).toEqual(groupsBefore);
        await selectHomeView({
            version: 1,
            activeTargetKind: 'server',
            activeTargetId: homeBScopeId,
            groups: groupsBefore ?? [],
        });
        const createHook = await renderProductionCreateCaller({
            activeServerId: homeAScopeId,
            targetServerId: homeBScopeId,
        });
        const initialModel = createHook.getCurrent();
        expect(initialModel.variant === 'simple'
            ? initialModel.simpleProps.targetServerId
            : initialModel.wizardProps.machine.serverId).toBe(homeBScopeId);

        try {
            await act(async () => await profiles.setActiveServerId(homeB.id, { scope: 'device' }));
            expect(profiles.getActiveServerSnapshot().serverId).toBe(homeBScopeId);
            await act(async () => await profiles.setActiveServerId(homeA.id, { scope: 'device' }));
            expect(profiles.getActiveServerSnapshot().serverId).toBe(homeAScopeId);

            // The realtime client records the Home's URL in its normalized (trailing-slash) form.
            const homeBSocketUrl = new URL(homeB.serverUrl).href;
            const homeBSocket = socketBoundary.controls.get(homeBSocketUrl);
            expect(homeBSocket).toBeDefined();
            const homeBConnectsBeforeOutage = socketBoundary.connects.mock.calls
                .filter(([url]) => url === homeBSocketUrl).length;
            await act(async () => {
                homeBSocket?.disconnect();
                homeBSocket?.reconnect();
            });
            expect(socketBoundary.connects.mock.calls.filter(([url]) => url === homeBSocketUrl)).toHaveLength(
                homeBConnectsBeforeOutage + 1,
            );
            expect(profiles.getActiveServerSnapshot().serverId).toBe(homeAScopeId);

            const { storage } = await import('@/sync/domains/state/storageStore');
            const originalPaths = storage.getState().authoringMemory.recentMachinePaths;
            socketBoundary.fetches.mockClear();
            socketBoundary.emits.mockClear();
            await act(async () => {
                await readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip' });
            });
            // Account authoring refreshes may still read focused Home A. Only
            // target-Machine admission and the spawn must stay on exact Home B.
            expect(socketBoundary.fetches.mock.calls
                .filter(([url]) => new URL(String(url)).pathname.startsWith('/v1/machines/machine-b')
                    || new URL(String(url)).pathname === '/v1/machines/read-batch')
                .every(([url]) => new URL(String(url)).origin === new URL(homeB.serverUrl).origin)).toBe(true);
            expect(sessionSpawnCalls()).toHaveLength(1);
            expect(sessionSpawnCalls()[0]).toMatchObject({
                serverUrl: homeB.serverUrl,
                token: homeBToken,
                input: { executionTarget: { serverId: homeBScopeId, machineId: 'machine-b' } },
            });
            expect(readStartFailure(createHook.getCurrent())).not.toBeNull();
            expect(routeBoundary.replace).not.toHaveBeenCalled();
            expect(observabilityBoundary.capture).not.toHaveBeenCalled();
            expect(storage.getState().authoringMemory.recentMachinePaths).toEqual(originalPaths);
        } finally {
            await createHook.unmount().catch(() => undefined);
        }
    });

    it.each([false, true])('retains exact-Home pending launch custody with checkout selection %s', async (withCheckout) => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        routeBoundary.params = { machineId: 'machine-b', directory: '/workspace/project/packages/app', spawnServerId: homeBScopeId };
        const createHook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId });
        const checkoutDraft: SessionAuthoringCheckoutCreationDraftV1 | null = withCheckout
            ? { kind: 'git_worktree', displayName: 'feature-session', baseRef: 'main', branchMode: 'new' }
            : null;
        try {
            const model = createHook.getCurrent();
            if (model.variant !== 'simple') throw new Error('Expected simple creator fixture');
            await act(async () => { model.simpleProps.setCheckoutCreationDraft(checkoutDraft); });
            socketBoundary.result = { type: 'pending', outcome: 'unknown', retryWithSameCreationKey: true };
            socketBoundary.emits.mockClear();
            await act(async () => { await readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip' }); });
            const { SessionSpawnNewInputV2Schema} = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2');
            const first = SessionSpawnNewInputV2Schema.parse(sessionSpawnCalls()[0]?.input);
            expect(first).toMatchObject({
                executionTarget: { serverId: homeBScopeId, machineId: 'machine-b' },
                directory: { kind: 'path', path: '/workspace/project/packages/app' },
                checkoutCreationDraft: checkoutDraft,
            });
            expect(first.creationKey).toBeTruthy();
            const pendingModel = createHook.getCurrent();
            const pendingProps = pendingModel.variant === 'simple' ? pendingModel.simpleProps : pendingModel.wizardProps.footer;
            expect(pendingProps.pendingLaunchAttempt?.status).toBe('failed_retryable');
            await act(async () => { await readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip' }); });
            expect(sessionSpawnCalls()).toHaveLength(2);
            const retry = SessionSpawnNewInputV2Schema.parse(sessionSpawnCalls()[1]?.input);
            expect(retry.creationKey).toBe(first.creationKey);
            expect(retry.checkoutCreationDraft).toEqual(checkoutDraft);
            expect(retry.executionTarget).toEqual(first.executionTarget);
        } finally {
            await createHook.unmount();
        }
    });

    it('mounts the durable source-context configuration without a recipe-only handoff replacing its folder', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().activateProfileScope({ serverId: homeAScopeId, accountId: 'account-a' });
        const { createSessionFixture } = await import('@/dev/testkit');
        const { openNewSessionSourceContextNavigation } = await import('../navigation/newSessionSourceContextNavigation');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const bindingHook = await renderHook(() => useServerCredentialAccountScopeBindings([homeBScopeId]));
        await vi.waitFor(() => expect(bindingHook.getCurrent().get(homeBScopeId)?.scope)
            .toEqual({ serverId: homeBScopeId, accountId: 'account-b' }));
        const source = createSessionFixture({ id: 'replay-source', serverId: homeBScopeId, metadata: {
            path: '/source/replay', host: 'home-b-machine', machineId: 'machine-b', flavor: 'codex',
        } });
        const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        sessionHttpBoundary = (rawUrl) => {
            const url = new URL(rawUrl);
            return url.origin === 'https://home-b.example.test' && url.pathname === '/v2/sessions/replay-source'
                ? Response.json(createPlainSessionByIdResponseFixture(source)) : null;
        };
        const outcome = await openNewSessionSourceContextNavigation({
            sourceSessionId: 'replay-source', forkPoint: { type: 'latest' }, serverId: homeBScopeId,
            accountLifetime: bindingHook.getCurrent().get(homeBScopeId),
            restoredDraftText: 'Continue this edited message',
            navigateToNewSession: route => { routeBoundary.params = { ...route.params }; },
        });
        if (outcome.kind !== 'opened') throw new Error(JSON.stringify(outcome));
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId, draftId: outcome.draftId });
        try {
            await vi.waitFor(() => {
                const model = hook.getCurrent();
                if (model.variant !== 'simple') throw new Error('Expected simple creator fixture');
                expect(model.simpleProps.selectedPath).toBe('/source/replay');
                expect(model.simpleProps.promptStore.getPrompt()).toBe('Continue this edited message');
            });
        } finally { await hook.unmount(); await bindingHook.unmount(); }
    });

    it.each([
        { source: 'ran on another account than the saved default', bound: 'studio', sent: 'studio' },
        { source: 'names no account', bound: null, sent: 'mine' },
        { source: 'is read only at a second try', bound: 'studio', sent: 'studio', unreadableAtFirst: true },
        { source: 'is known there only from the Session list', bound: 'studio', sent: 'studio', listedOnly: true },
        { source: 'is known there only from the Session list and names no account', bound: null, sent: 'mine', listedOnly: true },
    ] as const)('starts a continued draft opened on another device with the account it shows when the earlier Session $source', async ({ bound, sent, ...first }) => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().activateProfileScope({ serverId: homeAScopeId, accountId: 'account-a' });
        const { createSessionFixture } = await import('@/dev/testkit');
        const { createPlainSessionByIdResponseFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { createConnectedPurposeCatalogHttpBoundary } = await import('@/dev/testkit/harness/connectedAccountCatalogBoundary');
        const { getBundledAgentDeclaration } = await import('@/agents/catalog/catalog');
        const { qualifyPluginContributionReferenceV1, buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contributionIdentity');
        const { SessionSpawnNewInputV2Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2');
        const { getConnectedAccountCatalogValue } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
        const { writeSessionDraftLocalSupplement } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { openNewSessionSourceContextNavigation } = await import('../navigation/newSessionSourceContextNavigation');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const agent = getBundledAgentDeclaration('codex')!;
        const declared = agent.connectedAccounts![0]!;
        const service = qualifyPluginContributionReferenceV1(declared.service, agent.identity.pluginId);
        const serviceKey = buildQualifiedPluginContributionKey(service);
        const purposes = createConnectedPurposeCatalogHttpBoundary({ initialValue: { v: 1, bindings: [{
            purpose: { consumer: agent.identity, purpose: declared.purpose },
            target: { kind: 'account', account: { service, accountId: 'mine' } } }] } });
        const source = createSessionFixture({ id: 'earlier', serverId: homeBScopeId, metadata: {
            path: '/source/replay', host: 'home-b-machine', machineId: 'machine-b', flavor: 'codex',
            ...(bound ? { connectedServices: { v: 2, bindingsByServiceId: { [serviceKey]: { source: 'connected', selection: 'profile', profileId: bound } } } } : {}),
        } });
        let readable = true;
        sessionHttpBoundary = async (rawUrl, init) => {
            const url = new URL(rawUrl);
            if (url.origin !== 'https://home-b.example.test') return null;
            if (url.pathname === purposes.path) return purposes.handle(rawUrl, init);
            if (url.pathname !== '/v2/sessions/earlier') return null;
            return readable ? Response.json(createPlainSessionByIdResponseFixture(source))
                : Response.json({ error: 'Session not found' }, { status: 404 });
        };
        const scope = { serverId: homeBScopeId, accountId: 'account-b' };
        const bindingHook = await renderHook(() => useServerCredentialAccountScopeBindings([homeBScopeId]));
        await vi.waitFor(() => expect(bindingHook.getCurrent().get(homeBScopeId)?.scope).toEqual(scope));
        const opened = await openNewSessionSourceContextNavigation({
            sourceSessionId: 'earlier', forkPoint: { type: 'latest' }, serverId: homeBScopeId,
            accountLifetime: bindingHook.getCurrent().get(homeBScopeId), restoredDraftText: 'Go on here',
            navigateToNewSession: route => { routeBoundary.params = { ...route.params }; },
        });
        await bindingHook.unmount();
        if (opened.kind !== 'opened') throw new Error(JSON.stringify(opened));
        const { draftId } = opened;
        // The account chosen for a draft stays on the device where it was chosen.
        writeSessionDraftLocalSupplement({ scope, address: { kind: 'newSession', draftId }, patch: { newSessionLocalState: null } });
        readable = !('unreadableAtFirst' in first);
        const listedOnly = 'listedOnly' in first;
        if (listedOnly) {
            const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
            await profiles.setActiveServerId(homeBScopeId, { scope: 'device' });
            await profiles.setActiveServerId(homeBScopeId, { scope: 'tab' });
            storage.getState().activateProfileScope(scope);
            storage.setState(state => ({ sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
                [homeBScopeId]: { earlier: buildSessionListRenderableFromSession(source) } } }));
        }
        const hook = await renderProductionCreateCaller({ targetServerId: homeBScopeId, draftId,
            ...(listedOnly ? { activeServerId: homeBScopeId, accountId: 'account-b' } : { activeServerId: homeAScopeId }) });
        try {
            await vi.waitFor(() => expect(getConnectedAccountCatalogValue(scope, 'purposes')).toMatchObject({ status: 'ready', stale: false }));
            await flushHookEffects({ cycles: 8, turns: 4 });
            if (!readable) {
                const model = hook.getCurrent();
                const { canCreate, connectionStatus } = model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
                expect(canCreate).toBe(false);
                expect(connectionStatus?.action?.label).toBe('common.retry');
                readable = true;
                await act(async () => { connectionStatus!.action!.onPress(); });
                await flushHookEffects({ cycles: 8, turns: 4 });
            }
            // ChatGPT starts require a model. Choose one through the composer before exercising continuation.
            const model = hook.getCurrent();
            const selectModel = (model.variant === 'simple' ? model.simpleProps : model.wizardProps.agent).setModelMode;
            if (!selectModel) throw new Error('Missing model selection action');
            await act(async () => { selectModel('gpt-6-luna'); });
            await act(async () => { await readProductionCreateAction(hook.getCurrent())(); });
            expect(SessionSpawnNewInputV2Schema.parse(sessionSpawnCalls()[0]?.input)).toMatchObject({ sourceContext: { sourceSessionId: 'earlier' },
                connectedServices: { bindingsByServiceId: { [serviceKey]: { source: 'connected', selection: 'profile', profileId: sent } } } });
        } finally { await hook.unmount(); }
    });

    it.each([
        { sourceAvailable: true, sourceMessageRole: undefined, expectedCutoff: undefined },
        { sourceAvailable: false, sourceMessageRole: undefined, expectedCutoff: undefined },
        { sourceAvailable: true, sourceMessageRole: 'user' as const, expectedCutoff: 6 },
        { sourceAvailable: true, sourceMessageRole: 'agent' as const, expectedCutoff: 7 },
    ])('configures the authorized foreign-Home fork (access $sourceAvailable, selected role $sourceMessageRole)', async ({ sourceAvailable, sourceMessageRole, expectedCutoff }) => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createSessionFixture } = await import('@/dev/testkit');
        const { openSessionForkStrategyFlow } = await import('@/components/sessions/fork/openSessionForkStrategyFlow');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { SessionCurrentProjectionRecordV1Schema } = await import('@happier-dev/protocol/sessions/listing/response');
        const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        retirePresentationNotice();
        const source = createSessionFixture({ id: 'same-session', serverId: homeBScopeId, metadata: {
            path: '/source/home-b', host: 'home-b-machine', machineId: 'machine-b', flavor: 'codex',
        } });
        if (!source.access) throw new Error('Source fixture requires canonical Session access');
        storage.getState().applySessions([createSessionFixture({ id: source.id, serverId: homeAScopeId,
            metadata: { path: '/focused/home-a', host: 'home-a-machine', machineId: 'machine-a', flavor: 'codex' } })]);
        const sourceResponse = SessionCurrentProjectionRecordV1Schema.parse({
            id: source.id, seq: source.seq, createdAt: source.createdAt, updatedAt: source.updatedAt,
            active: source.active, activeAt: source.activeAt, encryptionMode: 'plain', dataEncryptionKey: null,
            metadata: JSON.stringify(source.metadata), metadataVersion: source.metadataVersion, metadataLayoutVersion: 0,
            agentState: null, agentStateVersion: source.agentStateVersion, pendingVersion: source.pendingVersion,
            responsibleAccountId: null, responsibleAccount: null, share: null,
            effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], audienceContext: null,
                capabilities: source.access.capabilities },
        });
        const sourceReads: Array<Readonly<{ home: string; authorization: string | null }>> = [];
        sessionHttpBoundary = (rawUrl, init) => {
            const url = new URL(rawUrl);
            if (url.pathname !== `/v2/sessions/${source.id}`) return null;
            sourceReads.push({ home: url.origin, authorization: new Headers(init?.headers).get('authorization') });
            if (url.origin !== 'https://home-b.example.test') return Response.json({ error: 'Session not found' }, { status: 404 });
            if (!sourceAvailable) return Response.json({ error: 'Access denied' }, { status: 403 });
            return Response.json({ session: sourceResponse });
        };
        modalBoundary.show.mockClear();
        openSessionForkStrategyFlow({
            sessionId: source.id, forkSupportSource: source,
            serverId: homeBScopeId, machineId: 'machine-b',
            forkPoint: sourceMessageRole ? { type: 'seq', upToSeqInclusive: 7 } : { type: 'latest' },
            sourceMessageRole,
            ...(sourceMessageRole === 'user' ? { firstUserSequence: 3, restoredDraftText: 'Editable source prompt' } : {}),
            settings: null, replayEnabled: true, executionRunsEnabled: false, agentSwitchingEnabled: true,
            navigation: { push: routeBoundary.push }, navigateToSession: vi.fn(),
            navigateToNewSession: route => { routeBoundary.params = { ...route.params }; },
        });
        const modal = modalBoundary.show.mock.calls[0]?.[0];
        if (!modal || typeof modal !== 'object' || !('props' in modal)
            || !modal.props || typeof modal.props !== 'object' || !('onConfigureNewSession' in modal.props)
            || typeof modal.props.onConfigureNewSession !== 'function') throw new Error('Missing Configure action');
        const configureNewSession = modal.props.onConfigureNewSession;
        await act(async () => { configureNewSession(); });
        if (!sourceAvailable) {
            await vi.waitFor(() => expect(readPresentationNotice()).toMatchObject({
                key: 'session-authoring-open', severity: 'error', message: 'errors.operationFailed',
            }));
            expect(routeBoundary.params.draftId).toBeUndefined();
            expect(sourceReads).toContainEqual({ home: 'https://home-b.example.test', authorization: `Bearer ${homeBToken}` });
            expect(sourceReads.every(read => read.home === 'https://home-b.example.test' && read.authorization === `Bearer ${homeBToken}`)).toBe(true);
            retirePresentationNotice();
            return;
        }
        await vi.waitFor(() => expect(routeBoundary.params.draftId).toEqual(expect.any(String)));
        const draftId = routeBoundary.params.draftId;
        if (!draftId) throw new Error('Configure did not open a durable draft');
        expect(readNewSessionDraftFromRepository({ scope: { serverId: homeBScopeId, accountId: 'account-b' }, draftId }))
            .toMatchObject({ selectedPath: '/source/home-b', selectedMachineId: 'machine-b' });
        expect(readNewSessionDraftFromRepository({ scope: { serverId: homeBScopeId, accountId: 'account-b' }, draftId })?.continuedSession)
            .toEqual({ sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: source.id,
                forkPoint: expectedCutoff === undefined ? { type: 'latest' } : { type: 'seq', upToSeqInclusive: expectedCutoff } } });
        if (sourceMessageRole === 'user') {
            expect(readNewSessionDraftFromRepository({ scope: { serverId: homeBScopeId, accountId: 'account-b' }, draftId }))
                .toMatchObject({ input: 'Editable source prompt' });
        }
        expect(readNewSessionDraftFromRepository({ scope: { serverId: homeAScopeId, accountId: 'account-a' }, draftId })).toBeNull();
        expect(sourceReads).toContainEqual({ home: 'https://home-b.example.test', authorization: `Bearer ${homeBToken}` });
        expect(sourceReads.every(read => read.home === 'https://home-b.example.test' && read.authorization === `Bearer ${homeBToken}`)).toBe(true);
    });

    it('pairs external authoring Action ingress with editable reopen and exactly one explicit Send', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().activateProfileScope({ serverId: homeAScopeId, accountId: 'account-a' });
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { SessionAuthoringOpenResultV1Schema } = await import('@happier-dev/protocol/plugins/ui');
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { SessionSpawnNewInputV2Schema} = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2');
        const { router } = await import('expo-router');
        const openDraftRoute = vi.fn<typeof router.push>();
        const route = vi.spyOn(router, 'push').mockImplementation(openDraftRoute);
        onTestFinished(() => { route.mockRestore(); });
        socketBoundary.emits.mockClear();
        const opened = await createDefaultActionExecutor().execute('session.authoring.open', {
            seed: { prompt: 'Help me update this review integration.' },
        }, { surface: 'ui', authority: 'present_user', serverId: homeAScopeId, expectedAccountId: 'account-a' });
        expect(opened.ok).toBe(true);
        if (!opened.ok) throw new Error(opened.errorCode);
        const acknowledgement = SessionAuthoringOpenResultV1Schema.parse(opened.result);
        if (acknowledgement.kind !== 'opened') throw new Error(JSON.stringify(acknowledgement));
        expect(openDraftRoute).toHaveBeenCalledExactlyOnceWith({ pathname: '/new', params: {
            draftId: acknowledgement.draftId, draftServerId: homeAScopeId, draftAccountId: 'account-a',
        } });
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draft = readNewSessionDraftFromRepository({ scope, draftId: acknowledgement.draftId });
        if (!draft) throw new Error('Expected the Action-owned draft');
        writeNewSessionDraftToRepository({ scope, draftId: acknowledgement.draftId, draft: { ...draft,
            input: 'My edited external integration request', selectedPath: '/external/review', selectedMachineId: 'machine-b',
            targetServerId: homeBScopeId, executionTarget: { kind: 'machine', target: { serverId: homeBScopeId, machineId: 'machine-b' } },
        } });
        resetSessionDraftRepositoryForTests();
        routeBoundary.params = {};
        const { createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { SessionCurrentProjectionRecordV1Schema} = await import('@happier-dev/protocol/sessions/listing/response');
        const { createSessionOwnerMetadataV1, createPlainSessionOwnerMetadataEnvelopeV1, projectSessionSharedMetadataV1 } =
            await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
        const metadata = { path: '/external/review', host: 'home-b-machine', machineId: 'machine-b', flavor: 'codex' };
        const admitted = createSessionOwnerMetadataV1({ metadata });
        if (!admitted.ok) throw new Error('Expected admitted created Session metadata');
        const record = SessionCurrentProjectionRecordV1Schema.parse({
            id: 'external-authoring-created', createdAt: 1, updatedAt: 1, seq: 0, active: false, activeAt: 0,
            encryptionMode: 'plain', dataEncryptionKey: null, metadataLayoutVersion: 1, metadataVersion: 1,
            metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
            ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(admitted.ownerMetadata),
            agentStateVersion: 0, agentState: null, share: null,
            effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: createSessionAccessFixture().capabilities },
            responsibleAccountId: null, responsibleAccount: null,
        });
        sessionHttpBoundary = url => new URL(url).pathname === `/v2/sessions/${record.id}`
            ? Response.json({ session: record }) : null;
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId, draftId: acknowledgement.draftId });
        try {
            expect(readNewSessionDraftFromRepository({ scope, draftId: acknowledgement.draftId })?.input).toBe('My edited external integration request');
            expect(sessionSpawnCalls()).toHaveLength(0);
            const { getConnectedAccountCatalogValue } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
            await vi.waitFor(() => expect(getConnectedAccountCatalogValue({ serverId: homeBScopeId, accountId: 'account-b' }, 'purposes')).toMatchObject({ status: 'ready', stale: false }));
            socketBoundary.result = { type: 'success', disposition: 'created', sessionId: 'external-authoring-created',
                executionTarget: { serverId: homeBScopeId, machineId: 'machine-b' }, organizationPlacement: { folderId: null, tagIds: [] },
                initialInput: { status: 'accepted', localId: 'external-first-turn' } };
            await act(async () => { await readProductionCreateAction(hook.getCurrent())(); });
            const spawns = sessionSpawnCalls();
            expect(spawns, JSON.stringify({ alerts: modalBoundary.alert.mock.calls,
                exceptions: observabilityBoundary.capture.mock.calls.map(([error]) => error instanceof Error ? error.stack : error),
                requests: socketBoundary.fetches.mock.calls,
                rpcMethods: socketBoundary.emits.mock.calls.map(([request]) => request.payload?.method),
            })).toHaveLength(1);
            expect(SessionSpawnNewInputV2Schema.parse(spawns[0]?.input)).toMatchObject({
                directory: { kind: 'path', path: '/external/review' }, initialInput: { text: 'My edited external integration request' },
            });
            const destination = new URL(String(routeBoundary.replace.mock.calls[0]?.[0]), 'https://happier.invalid');
            expect(destination.pathname).toBe('/session/external-authoring-created');
            expect(destination.searchParams.get('serverId')).toBe(homeBScopeId);
            expect(modalBoundary.alert).not.toHaveBeenCalled();
            expect(observabilityBoundary.capture).not.toHaveBeenCalled();
        } finally { await hook.unmount(); }
    });

    it.each([
        { edit: 'replace', launchHome: 'origin', birth: false, retireSource: false },
        { edit: 'clear-then-type', launchHome: 'origin', birth: false, retireSource: false },
        { edit: 'replace', launchHome: 'other', birth: false, retireSource: false },
        { edit: 'replace', launchHome: 'origin', birth: true, retireSource: false },
        { edit: 'replace', launchHome: 'other', birth: true, retireSource: false },
        { edit: 'replace', launchHome: 'other', birth: true, retireSource: true },
        { edit: 'replace', launchHome: 'other', birth: 'missing', retireSource: false },
    ] as const)('explicit Send retains the seeded Project setup origin after $edit prompt editing and $launchHome launch Home selections (birth=$birth, retireSource=$retireSource)', async ({ edit, launchHome, birth, retireSource }) => {
        const { log } = await import('@/log');
        const originDiagnosticCount = () => log.getLogs().filter(line => line.startsWith('[SessionAuthoringOrigin]')).length;
        const missingBirth = birth === 'missing';
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('', { applyConnectionManager: true }));
        await arrangeHomeB();
        const launchServerId = launchHome === 'origin' ? homeAScopeId : homeBScopeId;
        const launchProfile = launchHome === 'origin' ? homeA : homeB;
        const launchAccountId = launchHome === 'origin' ? 'account-a' : 'account-b';
        const launchToken = launchHome === 'origin' ? homeAToken : homeBToken;
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: launchServerId, groups: [] });
        const { writeNewSessionDraftToRepository, readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const [{ SessionCurrentProjectionRecordV1Schema}, { SessionSpawnNewInputV2Schema}] = await Promise.all([import('@happier-dev/protocol/sessions/listing/response'), import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2')]);
        const { projectSessionDisplayV1, sealSessionSharedDisplayEnvelopeV1, sealSessionOwnerDisplayEnvelopeV1} =
            await import('@happier-dev/protocol/sessions');
        const { ConnectedAccountCatalogRowReadResponseV1Schema, emptyConnectedAccountCatalogRecordV1 } =
            await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
        const { getConnectedAccountCatalogValue } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
        const { createSessionOwnerMetadataV1, createPlainSessionOwnerMetadataEnvelopeV1, projectSessionSharedMetadataV1,
            SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const origin = { kind: 'project', accountId: scope.accountId, page: 'scripts', comparisonId: 'original-comparison',
            layoutId: 'release-dashboard', surface: 'tabs', companion: 'files', resource: { kind: 'file', path: 'src/original.ts' },
            workspace: { serverId: homeAScopeId, workspaceId: 'original-workspace', machineId: 'original-machine', rootPath: '/original/project' } } as const;
        const setupPrompt = 'Review the original changes';
        // The edited draft still copies the original Project's files, so the receiving Home admits that source Machine.
        const originalMachine = (await import('@/dev/testkit')).createMachineFixture({ id: origin.workspace.machineId, activeAt: Date.now() });
        workspaceSyncSources.set(origin.workspace.machineId, { ...createPlainMachineRowFixture({
            id: origin.workspace.machineId, accountId: 'account-a', machine: originalMachine }), installationId: 'original-installation' });
        const { seedAndOpenNewSession } = await import('@/components/sessions/new/newSessionSeedComposer');
        const { admitProjectAuthoringOrigin } = await import('@/components/projects/detail/projectRouteState');
        const { createProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        storage.getState().activateProfileScope(scope);
        storage.getState().activateProjectAccountRowsScope(scope);
        storage.getState().applyProjectAccountRowsForScope(scope, createProjectAccountRowsFixture(scope, { workspaceRefs: [{
            id: origin.workspace.workspaceId, serverId: homeAScopeId, machineId: origin.workspace.machineId,
            rootPath: origin.workspace.rootPath, createdAtMs: 1,
        }] }));
        const lifetime = captureActiveServerAccountScopeLifetime();
        expect(seedAndOpenNewSession({ scope, createDraftId: () => draftId, isCurrent: () => lifetime?.isCurrent() === true,
            admitOrigin: origin => admitProjectAuthoringOrigin(origin, scope),
            seed: { origin, sessionName: 'Set up the checkout', prompt: setupPrompt,
                placement: { kind: 'exactTarget', serverId: homeAScopeId,
                    machineId: 'original-machine', directory: '/original/project' } },
            navigateToNewSession: () => { routeBoundary.params = { draftId }; },
        })).toMatchObject({ kind: 'opened', draftId });
        // Real setup opens the still-mounted repository; keep that warm path
        // alongside the existing serialized reopen cases.
        const reopenRepository = edit === 'clear-then-type' || launchHome === 'other';
        if (reopenRepository) resetSessionDraftRepositoryForTests();
        const reopened = readNewSessionDraftFromRepository({ scope, draftId });
        if (!reopened) throw new Error('Expected the persisted authoring draft');
        writeNewSessionDraftToRepository({ scope, draftId, draft: { ...reopened, targetServerId: launchServerId,
            selectedMachineId: 'machine-b', selectedPath: '/edited/project',
            executionTarget: { kind: 'machine', target: { serverId: launchServerId, machineId: 'machine-b' } } } });
        if (reopenRepository) resetSessionDraftRepositoryForTests();
        routeBoundary.params = {};
        const metadata = { path: '/edited/project', host: 'home-b-machine', machineId: 'machine-b', flavor: 'codex',
            work: { memoryEnabled: false, viewPreferences: { toolCalls: 'shown' } } };
        const admitted = createSessionOwnerMetadataV1({ metadata });
        if (!admitted.ok) throw new Error('Expected admitted created Session metadata');
        const sessionId = `created-origin-send-${edit}-${launchHome}-${birth}-${retireSource}`;
        let record = SessionCurrentProjectionRecordV1Schema.parse({
            id: sessionId, createdAt: 1, updatedAt: 1, seq: 0, active: false, activeAt: 0,
            encryptionMode: 'plain', dataEncryptionKey: null, metadataLayoutVersion: 1, metadataVersion: 1,
            metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
            ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(admitted.ownerMetadata),
            agentStateVersion: 0, agentState: null, share: null,
            effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: createSessionAccessFixture().capabilities },
            responsibleAccountId: null, responsibleAccount: null,
        });
        const writes: Array<{ url: string; patch: ReturnType<typeof SessionMetadataTuplePatchV1Schema.parse> }> = [];
        const originWrites: typeof writes = [];
        const relationships: unknown[] = [];
        sessionHttpBoundary = (url, init) => {
            if (new URL(url).pathname === '/v1/account/project-rows/authoring-session') {
                expect(new URL(url).origin).toBe(new URL(homeA.serverUrl).origin);
                expect(record.ownerMetadata).toMatchObject({ t: 'plain', v: { work: { authoringOriginV1: origin } } });
                relationships.push(JSON.parse(String(init?.body)));
                return Response.json({ status: 'absent' });
            }
            if (new URL(url).pathname === '/v1/account/entity-rows/connected-accounts/purposes') {
                expect(new URL(url).origin).toBe(new URL(launchProfile.serverUrl).origin);
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${launchToken}`);
                return Response.json(ConnectedAccountCatalogRowReadResponseV1Schema.parse({
                    status: 'present', revision: 1,
                    content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1('purposes') },
                }));
            }
            if (new URL(url).pathname !== `/v2/sessions/${sessionId}`) return null;
            expect(new URL(url).origin).toBe(new URL(launchProfile.serverUrl).origin);
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${launchToken}`);
            if (init?.method === 'PATCH') {
                const patch = SessionMetadataTuplePatchV1Schema.parse(JSON.parse(String(init.body)));
                if (patch.mode !== 'owner') throw new Error('Expected the owner-private tuple writer');
                writes.push({ url, patch });
                const previousOrigin = record.ownerMetadata?.t === 'plain' ? record.ownerMetadata.v.work?.authoringOriginV1 : undefined;
                const nextOrigin = patch.ownerMetadata.t === 'plain' ? patch.ownerMetadata.v.work?.authoringOriginV1 : undefined;
                // Runtime/model publications also PATCH this tuple. Count the
                // observed origin transition, not those independent mutations.
                if (JSON.stringify(previousOrigin) !== JSON.stringify(nextOrigin)) originWrites.push({ url, patch });
                record = SessionCurrentProjectionRecordV1Schema.parse({ ...record,
                    metadata: patch.sharedMetadata.ciphertext, ownerMetadata: patch.ownerMetadata,
                    metadataVersion: record.metadataVersion + 1, agentState: patch.agentState.ciphertext,
                    agentStateVersion: (record.agentStateVersion ?? 0) + 1 });
                return Response.json(SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
                    sharedMetadata: { version: record.metadataVersion }, agentState: { version: record.agentStateVersion } }));
            }
            return Response.json({ session: record });
        };
        socketBoundary.emits.mockClear();
        const createHook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: launchServerId, draftId,
            authoringOriginAtBirth: Boolean(birth) });
        try {
            // Send inherits the selected launch Account's defaults.
            // Let the real scoped reader admit its HTTP row before pressing the production action.
            await vi.waitFor(() => expect(getConnectedAccountCatalogValue({
                serverId: launchServerId, accountId: launchAccountId,
            }, 'purposes')).toMatchObject({ status: 'ready', stale: false }));
            const model = createHook.getCurrent();
            const composer = model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
            if (edit === 'clear-then-type') {
                await act(async () => { composer.setSessionPrompt(''); });
                expect(readNewSessionDraftFromRepository({ scope, draftId })?.input).toBe('');
            }
            const editedPrompt = 'Please inspect the project setup after my edits.';
            await act(async () => { composer.setSessionPrompt(editedPrompt); });
            const readAgentControls = () => {
                const current = createHook.getCurrent();
                return current.variant === 'simple' ? current.simpleProps : current.wizardProps.agent;
            };
            const codex = readAgentControls().agentPickerOptions?.find(option => option.id.includes('codex'));
            if (!codex) throw new Error('Expected the available Codex picker option');
            const selectAgent = readAgentControls().onAgentPickerSelect;
            if (!selectAgent) throw new Error('Missing Agent picker selection action');
            await act(async () => { selectAgent(codex.id); });
            const selectModel = readAgentControls().setModelMode;
            if (!selectModel) throw new Error('Missing model selection action');
            await act(async () => { selectModel('gpt-6-luna'); });
            const poolId = '00000000-0000-4000-8000-000000001013';
            // Pool selection resolves to an exact Machine and hands these route
            // operands to New Session. Exercise that production route consumer.
            routeBoundary.params = { ...routeBoundary.params,
                machineId: 'machine-b', spawnServerId: launchServerId, machinePoolId: poolId };
            await createHook.rerender();
            const { resolveNewSessionDraftAutoPersistDelayMs } = await import('./useNewSessionDraftAutoPersist');
            // Exercise the real delayed authoring write as well as the immediate
            // Composer write; sending before autosave would miss lost local custody.
            await act(async () => {
                await new Promise(resolve => setTimeout(resolve, resolveNewSessionDraftAutoPersistDelayMs({
                    platformOS: 'web', draftTextLength: editedPrompt.length,
                }) + 1));
            });
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.input).toBe(editedPrompt);
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({
                agentType: 'codex', modelSelection: { ref: { modelId: 'gpt-6-luna' } },
                executionTarget: { kind: 'machine', target: { serverId: launchServerId, machineId: 'machine-b' },
                    selectionOrigin: { kind: 'machine_pool', poolId } },
            });
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.authoringOrigin).toEqual(origin);
            expect(writes).toHaveLength(0);
            expect(sessionSpawnCalls()).toHaveLength(0);
            socketBoundary.result = { type: 'success', disposition: 'created', sessionId: record.id,
                executionTarget: { serverId: launchServerId, machineId: 'machine-b' },
                organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'accepted', localId: 'origin-first-turn' } };
            if (birth && !missingBirth) {
                const born = createSessionOwnerMetadataV1({ metadata: { ...metadata,
                    work: { ...metadata.work, authoringOriginV1: origin } } });
                if (!born.ok) throw new Error('Expected admitted daemon birth owner fixture');
                record = SessionCurrentProjectionRecordV1Schema.parse({ ...record,
                    ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(born.ownerMetadata), metadataVersion: 13 });
                const display = projectSessionDisplayV1({ sharedMetadata: projectSessionSharedMetadataV1({ metadata }),
                    ownerMetadata: born.ownerMetadata });
                if (!display.owner) throw new Error('Expected daemon birth owner display');
                const shared = await sealSessionSharedDisplayEnvelopeV1({ sessionMode: 'plain', display: display.shared });
                const owner = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), accountMode: 'plain', display: display.owner });
                if (!shared.ok || !owner.ok) throw new Error('Expected daemon birth display envelopes');
                record = SessionCurrentProjectionRecordV1Schema.parse({ ...record, displayProjectionV1: {
                    v: 1, sourceMetadataVersion: record.metadataVersion, metadataLayoutVersion: 1,
                    shared: shared.envelope, owner: owner.envelope,
                } });
            }
            socketBoundary.emits.mockClear();
            const diagnosticsBeforeSend = originDiagnosticCount();
            await act(async () => { await readProductionCreateAction(createHook.getCurrent())(); });
            const spawn = sessionSpawnCalls()[0];
            expect(spawn, JSON.stringify({ alerts: modalBoundary.alert.mock.calls,
                alertStacks: modalBoundary.alertStacks,
                errors: observabilityBoundary.capture.mock.calls.map(([error]) => error instanceof Error ? error.stack : error),
                requests: socketBoundary.fetches.mock.calls })).toBeDefined();
            expect(SessionSpawnNewInputV2Schema.parse(spawn?.input)).toMatchObject({
                executionTarget: { serverId: launchServerId, machineId: 'machine-b' },
                directory: { kind: 'path', path: '/edited/project' },
                initialInput: { text: editedPrompt },
                ...(birth ? { authoringOrigin: origin } : {}),
            });
            if (!birth) expect(spawn?.input).not.toHaveProperty('authoringOrigin');
            expect(record.ownerMetadata).toMatchObject({ t: 'plain', v: { work: {
                memoryEnabled: false, viewPreferences: { toolCalls: 'shown' },
                ...(!missingBirth ? { authoringOriginV1: origin } : {}),
            } } });
            if (birth) expect(originWrites).toHaveLength(0);
            else expect(writes.some(({ patch }) => patch.mode === 'owner' && patch.ownerMetadata.t === 'plain'
                && patch.ownerMetadata.v.work?.authoringOriginV1?.comparisonId === origin.comparisonId)).toBe(true);
            expect(relationships).toEqual(missingBirth ? [] : [{ key: { kind: 'workspace-ref', serverId: homeAScopeId, id: origin.workspace.workspaceId },
                session: { serverId: launchServerId, sessionId: record.id } }]);
            expect(record.metadata).not.toContain('original-comparison');
            expect(record.metadata).not.toContain('/original/project');
            expect(record.metadata).not.toContain('release-dashboard');
            const { resolveProjectAuthoringReturn } = await import('@/components/projects/detail/projectRouteState');
            const destination = resolveProjectAuthoringReturn(origin, { scope, workspaceRefs: [{
                id: origin.workspace.workspaceId, serverId: origin.workspace.serverId, machineId: origin.workspace.machineId,
                rootPath: origin.workspace.rootPath, createdAtMs: 1,
            }] });
            expect(destination.kind).toBe('ready');
            if (destination.kind !== 'ready') throw new Error('Expected admitted original return');
            expect(Object.fromEntries(new URL(destination.href, 'https://happier.test').searchParams)).toMatchObject({
                serverId: homeAScopeId, layoutId: 'release-dashboard', right: 'files', mobileSurface: 'tabs', initialFile: 'src/original.ts',
            });
            expect(routeBoundary.replace, JSON.stringify({ alerts: modalBoundary.alert.mock.calls,
                errors: observabilityBoundary.capture.mock.calls.map(([error]) => error instanceof Error ? error.stack : error),
                draft: readNewSessionDraftFromRepository({ scope, draftId }), route: routeBoundary.params,
                settingsScope: storage.getState().settingsScope,
            })).toHaveBeenCalled();
            if (missingBirth) {
                expect(originDiagnosticCount()).toBe(diagnosticsBeforeSend + 1);
                expect(modalBoundary.alert).not.toHaveBeenCalled();
                const cleared = readNewSessionDraftFromRepository({ scope, draftId });
                expect(cleared?.input ?? '').toBe('');
                expect(cleared?.launchUserAttemptId).toBeUndefined();
            }
            if (edit === 'replace') {
                await createHook.unmount();
                const recoveredDraftId = crypto.randomUUID();
                const recoveredAttemptId = crypto.randomUUID();
                writeNewSessionDraftToRepository({ scope, draftId: recoveredDraftId,
                    draft: { ...reopened, targetServerId: launchServerId,
                        executionTarget: { kind: 'machine', target: { serverId: launchServerId, machineId: 'machine-b' } },
                        launchUserAttemptId: recoveredAttemptId } });
                const { captureNewSessionDraftLaunchCurrentness } = await import('../modules/newSessionDraftLifecycle');
                captureNewSessionDraftLaunchCurrentness({ scope, draftId: recoveredDraftId, launchUserAttemptId: recoveredAttemptId });
                const { acquireSpawnAttemptCustody, markSpawnAttemptSubmitted } = await import('@/sync/domains/session/spawn/spawnAttemptNonceStore');
                const recoveredAttempt = { scope: { serverId: launchServerId, accountId: launchAccountId },
                    machineId: 'machine-b', targetFingerprint: `recovered:${recoveredAttemptId}`,
                    userAttemptId: recoveredAttemptId, seedNonce: `nonce:${recoveredAttemptId}` };
                await acquireSpawnAttemptCustody({ ...recoveredAttempt,
                    authoringOriginPersistence: birth ? 'daemon-birth' : 'legacy-checkpoint' });
                await markSpawnAttemptSubmitted({ ...recoveredAttempt, nonce: recoveredAttempt.seedNonce });
                if (!birth) record = SessionCurrentProjectionRecordV1Schema.parse({ ...record,
                    ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(admitted.ownerMetadata),
                    metadataVersion: record.metadataVersion + 1 });
                const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
                const { ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
                const { projectSessionSpawnNewActionResultV1, SessionSpawnNewResultV1Schema } =
                    await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1');
                actionOperationStore.mergeSnapshots({ serverId: launchServerId, snapshots: [ActionOperationSnapshotV1Schema.parse({
                    version: 1, operationId: `operation:${recoveredAttemptId}`, revision: 2,
                    actionId: 'session.spawn_new', state: 'succeeded', scope: { accountId: launchAccountId, machineId: 'machine-b' },
                    title: 'Create session', requestId: recoveredAttemptId, createdAt: 1, startedAt: 1, settledAt: 2,
                    cancellation: 'supported', result: projectSessionSpawnNewActionResultV1(SessionSpawnNewResultV1Schema.parse(socketBoundary.result)),
                })] });
                const { useNewSessionActionOperationReconciliation } = await import('./screenModel/useNewSessionActionOperationReconciliation');
                const disableDraftPersistence = vi.fn();
                const resetLaunchRequestId = vi.fn();
                const router = { replace: routeBoundary.replace };
                const originWritesBeforeRecovery = originWrites.length;
                const spawnCount = sessionSpawnCalls().length;
                if (retireSource) {
                    const boundaryBeforeRetirement = sessionHttpBoundary;
                    let armed = true;
                    sessionHttpBoundary = async (url, init) => {
                        if (armed && new URL(url).pathname === `/v2/sessions/${record.id}` && (!init?.method || init.method === 'GET')) {
                            armed = false;
                            await TokenStorage.setCredentialsForServerUrl(homeA.serverUrl, { serverId: homeAScopeId }, {
                                token: tokenFor('replacement-source-account'),
                            });
                        }
                        return await boundaryBeforeRetirement?.(url, init) ?? null;
                    };
                }
                const diagnosticsBeforeRecovery = originDiagnosticCount();
                const recovery = await renderHook(() => useNewSessionActionOperationReconciliation({
                    draftId: recoveredDraftId, requestId: recoveredAttemptId, draftScope: scope,
                    localCreationInFlight: false, disableDraftPersistence, resetLaunchRequestId, router,
                }));
                try {
                    if (retireSource) {
                        await vi.waitFor(() => expect(originDiagnosticCount()).toBe(diagnosticsBeforeRecovery + 1));
                        expect(relationships).toHaveLength(1);
                        expect(originWrites).toHaveLength(originWritesBeforeRecovery);
                        expect(disableDraftPersistence).not.toHaveBeenCalled();
                        expect(readNewSessionDraftFromRepository({ scope, draftId: recoveredDraftId })).not.toBeNull();
                        return;
                    }
                    if (missingBirth) {
                        await vi.waitFor(() => expect(originDiagnosticCount()).toBe(diagnosticsBeforeRecovery + 1));
                        expect(relationships).toHaveLength(0);
                    } else {
                        await vi.waitFor(() => expect(relationships).toHaveLength(2));
                    }
                    await vi.waitFor(() => expect(disableDraftPersistence).toHaveBeenCalledOnce());
                    expect(originWrites.length - originWritesBeforeRecovery).toBe(birth ? 0 : 1);
                    expect(sessionSpawnCalls()).toHaveLength(spawnCount);
                    if (!missingBirth) expect(record.ownerMetadata).toMatchObject({ t: 'plain', v: { work: { authoringOriginV1: origin } } });
                } finally { await recovery.unmount(); }
            }
        } finally {
            await createHook.unmount();
        }
    });

    it.each([false, true])('settles cold Session-shell Temporary computer recovery when origin publication is refused=%s', async (refusePublication) => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        const { writeNewSessionDraftToRepository, readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { createMaterializedRunnerProjectionFixture } = await import('@/dev/testkit/fixtures/runnerMaterializationFixtures');
        const { acceptRunnerCreatorActivationBinding, writePreparedRunnerCreatorLaunchCustody, readAcceptedRunnerCreatorActivationBinding } = await import('@/sync/domains/ephemeralRunner/runnerCreatorLaunchCustody');
        const { recoverMaterializedTemporaryComputerSessionForSession, settlePersistedMaterializedTemporaryComputerSession } = await import('@/components/sessions/new/navigation/settleMaterializedTemporaryComputerSession');
        const { createRunnerActivationClient } = await import('@/sync/api/ephemeralRunner/runnerActivationClient');
        const { ephemeralRunnerActivationPathV1 } = await import('@happier-dev/protocol/ephemeralRunner/routes');
        const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
        const { createServerRequestForServerAccountScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().activateProfileScope({ serverId: homeAScopeId, accountId: 'account-a' });
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        const { createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { RunnerPreparedAuthoringV1Schema } = await import('@happier-dev/protocol/ephemeralRunner/launchManifest');
        const { SessionCurrentProjectionRecordV1Schema} = await import('@happier-dev/protocol/sessions/listing/response');
        const { createSessionOwnerMetadataV1, createPlainSessionOwnerMetadataEnvelopeV1, projectSessionSharedMetadataV1,
            SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
        const scope = { serverId: homeBScopeId, accountId: 'account-b' };
        const draftId = crypto.randomUUID();
        const activationId = '00000000-0000-4000-8000-000000000095';
        const origin = { kind: 'project', accountId: 'account-a', page: 'scripts',
            workspace: { serverId: homeAScopeId, workspaceId: 'original-scripts', machineId: 'original-machine', rootPath: '/original/scripts' } } as const;
        const executionTarget = { kind: 'temporary_computer', serverId: homeBScopeId,
            artifactTarget: 'linux-x64', workspace: { kind: 'choose_on_endpoint' } } as const;
        writeNewSessionDraftToRepository({ scope, draftId, draft: {
            input: '', selectedMachineId: null, selectedPath: null, targetServerId: homeBScopeId,
            selectedProfileId: null, selectedSecretId: null, agentType: 'codex', permissionMode: 'default',
            acpSessionModeId: null, updatedAt: 1, authoringOrigin: origin, executionTarget,
            temporaryComputerActivationRef: { v: 1, activationId, createdOnDeviceLabel: 'Creating device' },
        } });
        const preparedAuthoring = RunnerPreparedAuthoringV1Schema.parse({
            v: 1, actionsSettings: { v: 1, actions: {} }, mcpMaterial: null, agentPluginDistribution: null,
            authoring: { targetType: 'new_session', executionTarget,
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.codex', localId: 'codex' } },
                permissionMode: 'default', modelSelection: null, transcriptStorage: 'persisted', profileId: null,
                environmentVariables: null, capabilitySelection: { mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [], forceExcludeServerIds: [] } },
                connectedServices: null, checkoutCreationDraft: null, resumeSessionId: null, terminal: null,
                windowsRemoteSessionLaunchMode: null, windowsRemoteSessionConsole: null, windowsTerminalWindowName: null,
                acpSessionModeId: null, sessionConfigOptionOverrides: null, access: null, primaryTeamId: null,
                organizationPlacement: { folderId: null, tagIds: [] } },
            composer: { text: '', references: [], attachments: [] }, files: [],
            attachmentDestination: { uploadLocation: 'workspace', workspaceRelativeDir: '.happier/uploads',
                vcsIgnoreStrategy: 'git_info_exclude', vcsIgnoreWritesEnabled: true },
        });
        const projection = createMaterializedRunnerProjectionFixture({ scope, activationId, draftId,
            sessionId: 'cold-origin-created', machineId: 'machine-b', preparedAuthoring });
        await writePreparedRunnerCreatorLaunchCustody({ scope, activationId, preparedAuthoring,
            attachmentUpload: { attachmentMessageLocalId: 'cold-attachments', firstTurnLocalId: 'cold-first-turn', maxFileBytes: 1024, files: [] } });
        await acceptRunnerCreatorActivationBinding(scope, projection);
        resetSessionDraftRepositoryForTests();
        const metadata = { path: '/temporary/edited', host: 'home-b-machine', machineId: 'machine-b', flavor: 'codex',
            work: { memoryEnabled: false } };
        const admitted = createSessionOwnerMetadataV1({ metadata });
        if (!admitted.ok) throw new Error('Expected admitted materialized Session');
        let record = SessionCurrentProjectionRecordV1Schema.parse({
            id: projection.sessionId, createdAt: 1, updatedAt: 1, seq: 0, active: false, activeAt: 0,
            encryptionMode: 'plain', dataEncryptionKey: null, metadataLayoutVersion: 1, metadataVersion: 1,
            metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
            ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(admitted.ownerMetadata),
            agentStateVersion: 0, agentState: null, share: null,
            effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: createSessionAccessFixture().capabilities },
            responsibleAccountId: null, responsibleAccount: null,
        });
        const { log } = await import('@/log');
        const logStart = log.getCount();
        let publicationAttempts = 0;
        sessionHttpBoundary = (url, init) => {
            if (new URL(url).pathname === ephemeralRunnerActivationPathV1(activationId)) return Response.json(projection);
            if (new URL(url).pathname !== `/v2/sessions/${record.id}`) return null;
            expect(new URL(url).origin).toBe(new URL(homeB.serverUrl).origin);
            if (init?.method === 'PATCH') {
                publicationAttempts += 1;
                if (refusePublication) return Response.json({ error: 'Forbidden' }, { status: 403 });
                const patch = SessionMetadataTuplePatchV1Schema.parse(JSON.parse(String(init.body)));
                if (patch.mode !== 'owner') throw new Error('Expected the owner tuple writer');
                record = SessionCurrentProjectionRecordV1Schema.parse({ ...record, metadata: patch.sharedMetadata.ciphertext,
                    ownerMetadata: patch.ownerMetadata, metadataVersion: record.metadataVersion + 1,
                    agentState: patch.agentState.ciphertext, agentStateVersion: (record.agentStateVersion ?? 0) + 1 });
                return Response.json(SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
                    sharedMetadata: { version: record.metadataVersion }, agentState: { version: record.agentStateVersion } }));
            }
            return Response.json({ session: record });
        };
        const activationClient = createRunnerActivationClient(createServerRequestForServerAccountScope({ scope,
            activeRequest: createServerFetchAtEndpoint({ endpointUrl: homeB.serverUrl, serverId: homeBScopeId }),
        }));
        const recover = () => recoverMaterializedTemporaryComputerSessionForSession({ scope, sessionId: record.id,
            candidates: [{ draftId, activationId, launchUserAttemptId: null }], readActivation: activationClient.read,
        });
        // Session-shell recovery already owns presentation; the real cold
        // recovery admits its retained draft through HTTP and canonical custody.
        await expect(recover()).resolves.toBe('settled');
        expect(publicationAttempts).toBeGreaterThan(0);
        if (record.ownerMetadata?.t !== 'plain') throw new Error('Expected plain owner metadata');
        expect(record.ownerMetadata.v.work?.memoryEnabled).toBe(false);
        expect(record.ownerMetadata.v.work?.authoringOriginV1).toEqual(refusePublication ? undefined : origin);
        expect(log.getLogs().slice(logStart).filter(line => line.startsWith('[SessionAuthoringOrigin]'))).toEqual(
            refusePublication ? [expect.stringContaining('"phase":"authoring_origin","code":"forbidden"')] : [],
        );
        await expect(readAcceptedRunnerCreatorActivationBinding(scope, activationId)).rejects.toBeDefined();
        expect(record.metadata).not.toContain('/original/scripts');
        expect(readNewSessionDraftFromRepository({ scope, draftId })?.temporaryComputerActivationRef ?? null).toBeNull();

        if (refusePublication) return;
        // A live Send supplies its own completion. Canonical recovery must
        // not add a second provenance writer after that caller's checkpoint.
        const hotDraftId = `${draftId}-hot`;
        const hotActivationId = '00000000-0000-4000-8000-000000000096';
        writeNewSessionDraftToRepository({ scope, draftId: hotDraftId, draft: {
            input: '', selectedMachineId: null, selectedPath: null, selectedProfileId: null,
            selectedSecretId: null, agentType: 'codex', permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
            authoringOrigin: origin, executionTarget, targetServerId: homeBScopeId } });
        const hotProjection = createMaterializedRunnerProjectionFixture({ scope, activationId: hotActivationId,
            draftId: hotDraftId, sessionId: 'hot-origin-created', machineId: 'machine-b', preparedAuthoring });
        await writePreparedRunnerCreatorLaunchCustody({ scope, activationId: hotActivationId, preparedAuthoring,
            attachmentUpload: { attachmentMessageLocalId: 'hot-attachments', firstTurnLocalId: 'hot-first-turn', maxFileBytes: 1024, files: [] } });
        await acceptRunnerCreatorActivationBinding(scope, hotProjection);
        record = SessionCurrentProjectionRecordV1Schema.parse({ ...record, id: hotProjection.sessionId,
            metadataVersion: 1, ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(admitted.ownerMetadata) });
        await settlePersistedMaterializedTemporaryComputerSession({ scope, draftId: hotDraftId,
            activationId: hotActivationId, sessionId: record.id, launchUserAttemptId: null, projection: hotProjection,
            complete: async () => sync!.patchSessionMetadataWithRetry(record.id,
                (value) => ({ ...value, work: { memoryEnabled: true } }), { serverId: scope.serverId }),
        });
        expect(record.ownerMetadata).toMatchObject({ t: 'plain', v: { work: { memoryEnabled: true } } });
        if (record.ownerMetadata?.t !== 'plain') throw new Error('Expected plain owner metadata');
        expect(record.ownerMetadata.v.work?.authoringOriginV1).toBeUndefined();
    });

    it.each([
        { birth: 'ordinary', listStatus: 200 },
        { birth: 'restricted', listStatus: 200 },
        { birth: 'restricted', listStatus: 503 },
    ] as const)('waits for the cold Project list on a $birth first Send (HTTP $listStatus)', async ({ birth, listStatus }) => {
        const { buildProjectNewSessionOrigin, buildProjectNewSessionSeed, admitProjectAuthoringOrigin } =
            await import('@/components/projects/detail/projectRouteState');
        const { seedAndOpenNewSession } = await import('@/components/sessions/new/newSessionSeedComposer');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { SessionCurrentProjectionRecordV1Schema } = await import('@happier-dev/protocol/sessions/listing/response');
        const { SessionMetadataTuplePatchV1Schema, SessionMetadataTuplePatchSuccessV1Schema } =
            await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
        const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { buildSessionCreationCorrespondence, normalizeSessionCreationOrganizationPlacementV1, readSessionCreationCorrespondence } =
            await import('@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1');
        const { buildCommittedLaunchMetadata } = await import('../../../../../../cli/src/agent/runtime/createSessionMetadata');
        const { buildScopedSessionBirthMetadata } = await import('@happier-dev/agents/session/state/metadataWriters');
        const { resolveBundledAgentIdFromContributionIdentity } = await import('@happier-dev/agents');
        const { PROJECT_SOURCES_READ_BATCH_PATH_V1 } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
        const { CURRENT_PENDING_INPUT_PROTOCOL_VERSION } = await import('@happier-dev/protocol/clientCompatibility/primitives');
        const { readSessionOwnerMetadataView } = await import('@/sync/domains/session/readSessionOwnerMetadataView');
        const { readSessionCheckoutLookup } = await import('@/sync/domains/session/sessionAcceptedWorkspace');
        const { createSessionPendingHttpBoundary } = await import('@/dev/testkit/harness/sessionPendingHttpBoundary');
        const { createSyncBackedSubmitPort } = await import('@/sync/domains/session/input/syncBackedSubmitPort');
        const { submitAppSessionComposerMessage } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const sessionId = birth === 'ordinary' ? 'cold-shared-ordinary-session'
            : 'scoped-start-O-cWVrvB91JswJNlgHbGttbj3wgeOSG0VOSyy5Ne0Yo';
        const pending = createSessionPendingHttpBoundary(sessionId);
        const source = { id: 'shared-cold-project', name: 'Shared Project', revision: 1,
            owner: { kind: 'account', accountId: 'project-owner' }, audience: [], createdByAccountId: 'project-owner' };
        const defaults = { ok: true, source, canManage: false, sessionDefaults: { revision: 1, defaults: {
            settings: { coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'always' },
        } } };
        const directory = '/workspace/shared-project';
        const machineId = 'machine-b';
        let homeIdentity = '';
        const checkout = () => ({ id: '1f6994f1-505b-4d91-b951-51835d29f7fe', serverId: homeIdentity,
            machineId, rootPath: directory, projectKey: 'recipient-project-key', createdAtMs: 1,
            source: { sourceId: source.id, revision: source.revision } });
        const releaseRows = createDeferred<void>();
        let holdRows = false;
        let heldListRequests = 0;
        let pendingPosts = 0;
        let record: ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture> | undefined;
        sessionHttpBoundary = async (url, init) => {
            const target = new URL(url);
            const { pathname } = target;
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
                const features = createRootLayoutFeaturesResponse({ capabilities: {
                    serverIdentity: { serverIdentityId: homeIdentity },
                } });
                features.capabilities.session.pendingInput = { protocolVersion: CURRENT_PENDING_INPUT_PROTOCOL_VERSION };
                return Response.json(features);
            }
            if (pathname === '/v1/home/governance/get') return Response.json({ homeDefaults: null });
            if (pathname === '/v1/account/project-rows/list') {
                if (holdRows) {
                    heldListRequests++;
                    await releaseRows.promise;
                    if (listStatus === 503) return Response.json({}, { status: 503 });
                }
                return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout()] }));
            }
            if (pathname === '/v1/account/project-rows/read') return Response.json({ status: 'absent' });
            if (pathname === `/v1/projects/sources/${source.id}`) return Response.json(defaults);
            if (pathname === PROJECT_SOURCES_READ_BATCH_PATH_V1) {
                return Response.json({ results: [{ sourceId: source.id, result: defaults }] });
            }
            if (pathname === `/v2/sessions/${sessionId}` && record) {
                if (init?.method === 'PATCH') {
                    const patch = SessionMetadataTuplePatchV1Schema.parse(JSON.parse(String(init.body)));
                    if (patch.mode !== 'owner') throw new Error('Expected the owner tuple writer');
                    record = SessionCurrentProjectionRecordV1Schema.parse({
                        ...record, metadata: patch.sharedMetadata.ciphertext, ownerMetadata: patch.ownerMetadata,
                        metadataVersion: record.metadataVersion + 1,
                        agentState: patch.agentState.ciphertext, agentStateVersion: (record.agentStateVersion ?? 0) + 1,
                    });
                    return Response.json(SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
                        sharedMetadata: { version: record.metadataVersion }, agentState: { version: record.agentStateVersion } }));
                }
                return Response.json({ session: record });
            }
            if (pathname === `/v1/sessions/${sessionId}/turns`) {
                return Response.json({ v: 1, sessionId, updatedAt: record?.updatedAt, turns: [] });
            }
            if (pathname === `/v1/sessions/${sessionId}/messages`) {
                return Response.json({ messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
            }
            const pendingResponse = pending.handle(target, init);
            if (pendingResponse) pendingPosts++;
            return pendingResponse ?? coreHttp(pathname);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('cold-shared-choices', {
            applyConnectionManager: true, beforeActivateHome: async home => { homeIdentity = home.serverIdentityId!; },
        }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const hook = await renderProductionCreateCaller({
            activeServerId: scope.serverId, targetServerId: scope.serverId, draftId,
            onAdmittedSpawn: async ({ admittedInput, sessionCreationTag }) => {
                if (!admittedInput) throw new Error('Expected the receiving start admission');
                expect(admittedInput.projectContext).toMatchObject({
                    projectRef: { projectKey: checkout().projectKey }, sourceRef: { sourceId: source.id },
                });
                const agentId = resolveBundledAgentIdFromContributionIdentity(admittedInput.agentTarget.identity);
                if (!agentId) throw new Error('Expected the bundled Agent from the start');
                const runtimeDescriptorV1 = { v: 1, agentId, agent: {} } as const;
                const organization = normalizeSessionCreationOrganizationPlacementV1(admittedInput.organizationPlacement);
                const metadata = birth === 'ordinary'
                    ? buildCommittedLaunchMetadata({
                        directory, options: {
                            runtimeDescriptorV1,
                            sessionCreationCorrespondence: buildSessionCreationCorrespondence({
                                identity: { sessionCreationTag },
                                recipe: {
                                    execution: { machineId: admittedInput.executionTarget.machineId, directory: admittedInput.directory },
                                    organization, agentTarget: admittedInput.agentTarget, projectContext: admittedInput.projectContext,
                                },
                            }),
                        },
                    })
                    : buildScopedSessionBirthMetadata(admittedInput.executionTarget.machineId, {
                        ...admittedInput, directory: admittedInput.directory, sessionStartProjectContext: admittedInput.projectContext,
                    });
                const path = 'path' in metadata ? metadata.path : undefined;
                if (typeof path !== 'string') throw new Error('Expected the birth path');
                const host = 'host' in metadata && typeof metadata.host === 'string' ? metadata.host : '';
                const now = Date.now();
                record = SessionCurrentProjectionRecordV1Schema.parse({
                    ...createPlainSessionCurrentProjectionRecordFixture({
                        id: sessionId, metadata: { ...metadata, path, host, runtimeDescriptorV1 },
                        active: false, activeAt: now, createdAt: now, updatedAt: now,
                    }),
                    ownerAccountId: scope.accountId, pendingVersion: 0, pendingCount: 0,
                });
                return { type: 'success', disposition: 'created', sessionId,
                    executionTarget: admittedInput.executionTarget, organizationPlacement: organization,
                    initialInput: { status: 'notRequested' } };
            },
            beforeMount: async () => {
                await sync!.refreshProjectAccountRows(undefined, { fresh: true });
                const workspace = { serverId: scope.serverId, workspaceId: checkout().id, machineId, rootPath: directory };
                const origin = buildProjectNewSessionOrigin({ scope, workspace, page: 'overview', routeParams: {} });
                if (!origin) throw new Error('Expected the Project New Session origin');
                const lifetime = captureActiveServerAccountScopeLifetime();
                expect(seedAndOpenNewSession({ scope, createDraftId: () => draftId,
                    isCurrent: () => lifetime?.isCurrent() === true,
                    admitOrigin: origin => admitProjectAuthoringOrigin(origin, scope),
                    seed: buildProjectNewSessionSeed(workspace, origin),
                    navigateToNewSession: () => { routeBoundary.params = { draftId }; },
                })).toMatchObject({ kind: 'opened', draftId });
            },
        });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().managedDefaults?.projectRead?.status).toBe('ready'));
            await act(async () => { await readProductionCreateAction(hook.getCurrent())({ initialMessage: 'skip' }); });
            expect(record, JSON.stringify(modalBoundary.alert.mock.calls)).toBeDefined();
        } finally {
            await hook.unmount();
        }

        // Reopen with a cold census while the daemon's later workspace publication has yet to arrive.
        holdRows = true;
        storage.getState().clearProjectAccountRowsScope();
        storage.getState().activateProjectAccountRowsScope(scope);
        const rows = sync!.refreshProjectAccountRows(undefined, { fresh: true }).then(
            () => null,
            (error: unknown) => error,
        );
        try {
            await vi.waitFor(() => expect(heldListRequests).toBe(1));
            expect(await sync!.ensureSessionVisibleForMessageRoute(sessionId, {
                serverId: scope.serverId, forceRefresh: true, hydrateMessages: false,
            })).toMatchObject({ kind: 'available' });
            const session = storage.getState().sessions[sessionId]!;
            const metadata = readSessionOwnerMetadataView(session);
            expect(session.projectKey ?? null).toBeNull();
            expect(metadata?.workspaceId).toBeUndefined();
            expect(metadata?.projectId).toBeUndefined();
            expect(metadata).toMatchObject({ machineId, path: directory });
            const correspondence = readSessionCreationCorrespondence(metadata);
            if (birth === 'ordinary') {
                expect(correspondence?.recipe.projectContext).toMatchObject({
                    projectRef: { projectKey: checkout().projectKey }, sourceRef: { sourceId: source.id },
                });
            } else {
                expect(correspondence).toBeNull();
            }
            expect(readSessionCheckoutLookup(session, scope, storage.getState())).toBe('reading');

            const localId = 'cold-shared-project-send';
            const sending = submitAppSessionComposerMessage(createSyncBackedSubmitPort(), {
                session, sessionId, serverId: scope.serverId, text: 'Start on this shared Project',
                accountLifetime: captureActiveServerAccountScopeLifetime() ?? undefined,
                callerSurface: 'session_composer', localId, configuredMode: 'agent_queue', sessionInactiveResumePolicy: 'manual',
                requestedAction: { v: 1, kind: 'enqueue' }, resumeCapabilityOptions: {},
            });
            let sendSettled = false;
            void sending.then(() => { sendSettled = true; }, () => { sendSettled = true; });
            await vi.waitFor(() => {
                const optimistic = storage.getState().sessionPending[sessionId]?.messages.find(message => message.localId === localId);
                expect(sendSettled || optimistic?.source === 'local_outbound' || pending.enqueued.has(localId)).toBe(true);
            });
            const postedBeforeRows = pending.enqueued.has(localId);
            releaseRows.resolve();
            const listError = await rows;
            if (listStatus === 503) expect(listError).toMatchObject({ name: 'RetryableServerResponseError' });
            else expect(listError).toBeNull();
            const sent = await sending;
            expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success', persistence: 'pending', localId });
            const expectedPreferences = listStatus === 200
                ? { v: 1, bigWork: 'show_plan_first', bigWorkSource: 'project', saveAsTasks: 'always', saveAsTasksSource: 'project' }
                : { v: 1, notices: [
                    { id: 'coordinationBigWork', status: 'unavailable', source: 'project' },
                    { id: 'coordinationSaveAsTasks', status: 'unavailable', source: 'project' },
                ] };
            expect({
                postedBeforeRows,
                pendingPosts,
                pending: pending.enqueued.get(localId),
            }).toMatchObject({
                postedBeforeRows: false,
                pendingPosts: 1,
                pending: { content: { v: { meta: { workStartPreferencesV1: expectedPreferences } } } },
            });
            expect(heldListRequests).toBe(1);
        } finally {
            releaseRows.resolve();
            await rows;
        }
    });

    it('shows a fixed Team setting for an untouched Project folder and sends its Project context', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { teamSummaryFixture, teamPolicyFixture } = await import('@/dev/testkit/fixtures/teamFixtures');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { ProjectSourcesReadOutputV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
        const features = createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } });
        const directory = '/workspace/prefilled-project';
        const team = teamSummaryFixture({ viewerRole: 'member', policy: teamPolicyFixture({
            managedDefaultsStatus: 'available', managedDefaults: { groups: {}, team: {
                fixedSettings: { coordinationHelperQuietReport: { afterMinutes: 30 } },
            } },
        }) });
        const source = { id: 'prefilled-source', name: 'Shared project', revision: 1,
            owner: { kind: 'team', teamId: team.id }, audience: [], createdByAccountId: 'owner' };
        let homeIdentity: string | null = null;
        const checkout = () => ({ id: 'prefilled-checkout', serverId: homeIdentity!, machineId: 'machine-b',
            rootPath: directory, projectKey: 'prefilled-project', createdAtMs: 1, source: { sourceId: source.id, revision: source.revision } });
        let sourceRequested = false;
        const releaseSource = createDeferred<void>();
        sessionHttpBoundary = async url => {
            const { pathname } = new URL(url);
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities, serverIdentity: { serverIdentityId: homeIdentity } } });
            if (pathname === '/v1/teams/list') return Response.json({ items: [team], nextCursor: null });
            if (pathname === '/v1/teams/get') return Response.json(team);
            if (pathname === '/v1/home/governance/get') return Response.json({ homeDefaults: null });
            if (pathname === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout()] }));
            if (pathname === '/v1/account/project-rows/read') return Response.json({ status: 'absent' });
            if (pathname === `/v1/projects/sources/${source.id}`) {
                sourceRequested = true;
                await releaseSource.promise;
                return Response.json(ProjectSourcesReadOutputV1Schema.parse({ ok: true, source, canManage: false, sessionDefaults: { revision: 1, defaults: {
                    placement: { kind: 'machine', target: { serverId: checkout().serverId, machineId: 'elsewhere' } },
                } } }));
            }
            return coreHttp(pathname);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('prefilled-project', { applyConnectionManager: true,
            beforeActivateHome: async home => { homeIdentity = home.serverIdentityId!; } }));
        routeBoundary.params = { spawnServerId: homeAScopeId };
        const hook = await renderProductionCreateCaller({
            activeServerId: homeAScopeId,
            targetServerId: homeAScopeId,
            beforeMount: async () => {
                await sync!.refreshMachinesThrottled({ force: true });
                expect(storage.getState().machines['machine-b']?.metadata?.homeDir).toBe('/workspace');
                const projectRows = await sync!.projectAccountRowsOwnerFor({ serverId: homeAScopeId, accountId: 'account-a' });
                if (!projectRows) throw new Error('Expected the Home’s Project rows owner');
                const census = await projectRows.read();
                expect(census.workspaceRefs).toContainEqual(expect.objectContaining({ id: checkout().id }));
                await sync!.applyAuthoringMemoryDelta({ recentMachinePath: { machineId: 'machine-b', path: directory } });
            },
        });
        const composer = () => {
            const model = hook.getCurrent();
            return model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
        };
        try {
            await act(async () => composer().promptStore.setPrompt('Start in the remembered Project folder.'));
            const projectRead = () => hook.getCurrent().managedDefaults?.projectRead;
            await vi.waitFor(() => expect(projectRead()?.input).toMatchObject({ projectRef: { projectKey: checkout().projectKey } }));
            await vi.waitFor(() => expect(sourceRequested).toBe(true));
            expect(composer().canCreate).toBe(false);
            expect(sessionSpawnCalls()).toHaveLength(0);
            await act(async () => releaseSource.resolve());
            await vi.waitFor(() => expect(projectRead()?.data, JSON.stringify({ input: projectRead()?.input, status: projectRead()?.status, error: projectRead()?.error })).toMatchObject({ source: { id: source.id } }));
            await vi.waitFor(() => expect(composer().canCreate).toBe(true));
            const renderOptions = composer().agentInputExtraActionChips?.find(chip => chip.controlId === 'options')?.collapsedContentPopover?.renderContent;
            if (typeof renderOptions !== 'function') throw new Error('Expected Before it starts');
            const options = await renderScreen(<>{renderOptions({ requestClose: () => {}, maxHeight: 560 })}</>);
            try {
                const line = 'before-start.coordinationHelperQuietReport';
                expect(options.findByTestId(`${line}.from`)?.props.children).toBe('leveledSettings.source.fixedBy');
                await options.pressByTestIdAsync(line);
                expect(options.findByTestId(`${line}:5`)).toBeNull();
            } finally { await options.unmount(); }
            socketBoundary.result = { type: 'pending', outcome: 'unknown', retryWithSameCreationKey: true };
            await act(async () => { await readProductionCreateAction(hook.getCurrent())({ initialMessage: 'skip' }); });
            await vi.waitFor(() => expect(sessionSpawnCalls(), readStartFailure(hook.getCurrent())?.text).toHaveLength(1));
            const receiver = sessionCreationHttpBoundaries.get(new URL(homeA.serverUrl).origin);
            expect(receiver?.requests[0]?.input).toMatchObject({ projectContext: {
                projectRef: { serverId: homeAScopeId, projectKey: checkout().projectKey },
                sourceRef: { serverId: homeAScopeId, sourceId: source.id },
            } });
            expect(sessionSpawnCalls()[0]?.input).toMatchObject({
                executionTarget: { serverId: homeAScopeId, machineId: 'machine-b' },
                directory: { kind: 'path', path: directory },
            });
        } finally {
            releaseSource.resolve();
            await hook.unmount();
        }
    });

    it.each([true, false])('reads Project defaults once per qualified Project for the composer and working-folder hint (same: %s)', async (sameProject) => {
        // Project defaults are an Account read, so the Home needs its connection.
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`project-defaults-${sameProject}`, { applyConnectionManager: true }));
        const { createSessionFixture } = await import('@/dev/testkit');
        const { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowReadRequestV1Schema } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const directory = '/workspace/project';
        const composerProject = { serverId: homeAScopeId, projectKey: 'composer-project' };
        const hintProjectKey = sameProject ? composerProject.projectKey : 'working-folder-project';
        const workspaceRefs = [{ id: 'working-folder', serverId: homeAScopeId, machineId: 'machine-b',
            rootPath: directory, projectKey: hintProjectKey, createdAtMs: 1 }];
        const projectReads: string[] = [];
        sessionHttpBoundary = async (url, init) => {
            const parsed = new URL(url);
            if (parsed.origin === new URL(homeA.serverUrl).origin) {
                if (parsed.pathname === PROJECT_ACCOUNT_ROWS_ROUTE_V1) {
                    return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs }));
                }
                if (parsed.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) {
                    const { key } = ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    if (key.kind !== 'project-session-defaults') return Response.json({ status: 'absent' });
                    projectReads.push(key.projectKey);
                    const value = { preferredLocalCheckout: key.projectKey === composerProject.projectKey ? 'same_folder' : 'own_worktree' };
                    return Response.json({ status: 'present', row: { key, revision: 1, content: { t: 'plain', v: { key, value } } } });
                }
            }
            return coreHttp(parsed.pathname);
        };
        routeBoundary.params = { machineId: 'machine-b', directory, spawnServerId: homeAScopeId };
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId,
            projectContext: { projectRef: composerProject } });
        try {
            const now = Date.now();
            const working = createSessionFixture({ id: 'working-folder-session', serverId: homeAScopeId,
                active: true, thinking: true, activeAt: now, updatedAt: now, thinkingAt: now,
                metadata: { path: directory, host: 'home-b-machine', machineId: 'machine-b' } as never });
            await act(async () => {
                applyProjectAccountRowsFixture(storage, { workspaceRefs });
                storage.setState({ sessions: { [working.id]: working }, isDataReady: true });
            });
            function MountedComposerBottom() {
                const model = React.useSyncExternalStore(hook.subscribe, hook.getCurrent);
                return <>{(model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer).composerBottomContent}</>;
            }
            const bottom = await renderScreen(<MountedComposerBottom />);
            try {
                await vi.waitFor(() => expect(hook.getCurrent().managedDefaults?.projectRead.data?.personalDefaultsRow).toMatchObject({
                    defaults: { preferredLocalCheckout: 'same_folder' },
                }));
                await flushHookEffects();
                if (!sameProject) await vi.waitFor(() => expect(projectReads).toContain(hintProjectKey));
                expect(projectReads.filter(projectKey => projectKey === composerProject.projectKey)).toHaveLength(1);
                expect(projectReads).toHaveLength(sameProject ? 1 : 2);
            } finally { await bottom.unmount(); }
        } finally { await hook.unmount(); }
    });

    it('files an in-session composer automation in the single Session birth', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        const { NEW_SESSION_TRIGGERS_CHIP_KEY } = await import('../newSessionActionChipPlacements');
        const { SessionSpawnNewInputV2Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2');
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId });
        try {
            const readProps = () => {
                const model = hook.getCurrent();
                return model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
            };
            await act(async () => readProps().setSessionPrompt('Read the release notes.'));
            await vi.waitFor(() => expect(readProps().agentInputExtraActionChips?.some(
                chip => chip.key === NEW_SESSION_TRIGGERS_CHIP_KEY)).toBe(true));
            const renderAutomation = readProps().agentInputExtraActionChips?.find(
                chip => chip.key === NEW_SESSION_TRIGGERS_CHIP_KEY)?.renderCollapsedPopover;
            if (!renderAutomation) throw new Error('Expected the mounted composer Automations chip');
            const automation = await renderScreen(<>{renderAutomation({ anchorRef: React.createRef(), onRequestClose: () => {} })}</>);
            try {
                await automation.pressByTestIdAsync('new-session-automation-in');
                await vi.waitFor(() => expect(automation.findHostByTestId('new-session-automation-in:here')).not.toBeNull());
                await automation.pressByTestIdAsync('new-session-automation-in:here');
                await vi.waitFor(() => expect(automation.findHostByTestId('new-session-automation-then')).not.toBeNull());
                await act(async () => automation.changeTextByTestId('new-session-automation-then', 'Summarize what changed.'));
                await automation.pressByTestIdAsync('new-session-automation-add');
            } finally {
                await automation.unmount();
            }

            expect(readProps().automationSubmit).toBeUndefined();
            expect(sessionSpawnCalls()).toHaveLength(0);
            socketBoundary.result = {
                type: 'success', disposition: 'created', sessionId: 'created-with-automation',
                executionTarget: { serverId: homeBScopeId, machineId: 'machine-b' },
                organizationPlacement: { folderId: null, tagIds: [] },
                initialInput: { status: 'accepted', localId: 'original-composer-input' },
            };
            await act(async () => { await readProductionCreateAction(hook.getCurrent())(); });

            expect(sessionSpawnCalls()).toHaveLength(1);
            expect(SessionSpawnNewInputV2Schema.parse(sessionSpawnCalls()[0]?.input)).toMatchObject({
                initialInput: { text: 'Read the release notes.' },
                initialTriggers: [{
                    trigger: { kind: 'sessionLifecycle', events: ['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'] },
                    target: { kind: 'inline', definition: { blocks: [{ document: { text: 'Summarize what changed.' } }] } },
                }],
            });
            expect(socketBoundary.fetches.mock.calls.filter(([url, method]) => method === 'POST'
                && /\/(?:automations|runs)(?:\/|$)/u.test(new URL(url).pathname))).toEqual([]);
        } finally {
            await hook.unmount();
        }
    });

    it('opens a pre-sentence schedule from the mounted composer in the Workflow editor', async () => {
        const { writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { readNewSessionAutomationHandoffSeed } = await import('@/sync/domains/workflows/newSessionAutomationHandoffSeed');
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = (url) => coreHttp(new URL(url).pathname);
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('legacy-automation', { applyConnectionManager: true }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const clientId = crypto.randomUUID();
        const trigger = { clientId, definition: { kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1-5', everyMs: null, timezone: 'Europe/Zurich' } } } as const;
        routeBoundary.params = {
            machineId: 'machine-b', directory: '/workspace/project', spawnServerId: scope.serverId,
            draftServerId: scope.serverId, draftAccountId: scope.accountId,
            backendTargetKey: 'agent:happier.agent.codex/codex',
        };
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: 'Keep my old schedule', selectedMachineId: 'machine-b', selectedPath: '/workspace/project',
            selectedProfileId: null, selectedSecretId: null, agentType: 'codex', permissionMode: 'default',
            targetServerId: scope.serverId, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            executionTarget: { kind: 'machine', target: { serverId: scope.serverId, machineId: 'machine-b' } },
            acpSessionModeId: null, updatedAt: 1, entryIntent: 'session',
            automationDraft: { enabled: true, name: 'Old schedule', description: '', triggers: [trigger] },
        } });
        routeBoundary.push.mockClear();
        const hook = await renderProductionCreateCaller({ activeServerId: scope.serverId, targetServerId: scope.serverId, draftId });
        try {
            const model = hook.getCurrent();
            const props = model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
            expect(props.automationSubmit).toBeUndefined();
            await vi.waitFor(() => expect(routeBoundary.push).toHaveBeenCalledWith(expect.objectContaining({
                pathname: '/workflows/new',
                params: expect.objectContaining({ newSessionDraftSeedId: expect.any(String), serverId: scope.serverId }),
            })));
            const route = routeBoundary.push.mock.lastCall?.[0] as { params: { newSessionDraftSeedId: string } };
            expect(readNewSessionAutomationHandoffSeed(route.params.newSessionDraftSeedId, scope)).toMatchObject({
                kind: 'ready', name: 'Old schedule', triggers: [trigger],
                project: { machineId: 'machine-b', directory: '/workspace/project' },
            });
            expect(routeBoundary.push).toHaveBeenCalledOnce();
            expect(sessionSpawnCalls()).toHaveLength(0);
        } finally { await hook.unmount(); }
    });

    it.each([false, true])('creates an automation without a folder when the chosen Preset starts without one (on a machine only the person can start: %s)', async startedByPerson => {
        const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { writeNewSessionDraftToRepository, readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const automations = createWorkflowAutomationHttpBoundary();
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = async (url, init) => {
            const parsed = new URL(url);
            if (parsed.origin === 'https://home-a-preset-folder.example.test') {
                if (parsed.pathname.startsWith('/v1/artifacts')) return artifacts.handle(`${parsed.pathname}${parsed.search}`, init);
                const response = await automations.handle(parsed, init);
                if (response) return response;
            }
            return coreHttp(parsed.pathname);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('preset-folder', { applyConnectionManager: true }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const clientId = crypto.randomUUID();
        routeBoundary.params = { machineId: 'machine-b', spawnServerId: scope.serverId,
            draftServerId: scope.serverId, draftAccountId: scope.accountId };
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: 'Read the release notes.', selectedMachineId: 'machine-b', selectedPath: null,
            // The built-in Work Preset starts without a folder; the composer still remembers the machine's own.
            selectedProfileId: 'builtin:work', selectedSecretId: null, agentType: 'codex', permissionMode: 'default',
            targetServerId: scope.serverId, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            executionTarget: { kind: 'machine', target: { serverId: scope.serverId, machineId: 'machine-b' } },
            acpSessionModeId: null, updatedAt: 1, entryIntent: 'session',
            automationDraft: { enabled: true, name: '', description: '', creationMode: 'composer', pendingAutomationId: clientId,
                triggers: [{ clientId, definition: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1-5', everyMs: null, timezone: 'Europe/Zurich' } } }] },
        } });
        const hook = await renderProductionCreateCaller({ activeServerId: scope.serverId, targetServerId: scope.serverId, draftId,
            ...(startedByPerson ? { managedInputRuntime: { nativeReady: true, wakeState: null,
                newSessionWake: { kind: 'unavailable', reason: 'no_controller' } } } : {}) });
        const readProps = () => {
            const model = hook.getCurrent();
            return model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
        };
        try {
            await vi.waitFor(() => expect(readProps().folderChipState).toEqual({ kind: 'none' }));
            expect(hook.getCurrent()).toMatchObject({ simpleProps: { selectedPath: '' } });
            await vi.waitFor(() => expect(readProps().automationSubmit?.disabled).toBe(false));
            // Said before Create, which stays the person's decision.
            expect(readProps().automationStatus?.status).toEqual(startedByPerson ? { kind: 'startsFromYourDevices' } : undefined);
            await act(async () => { await readProps().automationSubmit?.submit(); });
            await vi.waitFor(() => expect(readProps().automationStatus?.status).toMatchObject({ kind: 'created' }));
            // Creating it changes nothing about who can start the machine, so it is still said.
            expect(readProps().automationStatus?.status).toEqual({ kind: 'created', when: expect.any(String),
                ...(startedByPerson ? { startsFromYourDevices: true } : {}) });
            // The Run still names its computer; the definition says it starts there without a folder.
            expect(automations.creates).toMatchObject([{ assignments: [{ machineId: 'machine-b' }],
                executionRecipe: { workflow: { v: { workspace: { directory: '~' } } } } }]);
            const [definition] = artifacts.list();
            expect(JSON.parse(artifacts.readPlainBody(definition!.id)!)).toMatchObject({
                definition: { defaults: { conversation: { kind: 'fresh', directory: { kind: 'managed' } } } } });
            // The Preset's "no folder" isn't saved as the person's own choice.
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.directoryKind).toBeUndefined();
        } finally { await hook.unmount(); }
    });

    it.each([
        'named', 'omitted', 'stale', 'failure', 'pending', 'explicit', 'lateAgentSettings', 'keySetup', 'keySetupWithCache',
    ] as const)('keeps the opened Preset version when New Session starts from an Account provider pool after opening Settings (%s)', async (choice) => {
        const holdsSettingsKey = choice === 'keySetup' || choice === 'keySetupWithCache';
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { NewSessionSimplePanel } = await import('@/components/sessions/new/components/NewSessionSimplePanel');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { saveAccountSettings, savePendingAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { SESSION_DRAFT_V2_ROUTE_LIST, SESSION_DRAFT_V2_ROUTE_MUTATE, SESSION_DRAFT_V2_ROUTE_READ,
            SessionDraftMutateRequestV2Schema, SessionDraftReadRequestV2Schema } = await import('@happier-dev/protocol/drafts/sessionDraftsV2');
        const { MultiProviderPoolV1Schema } = await import('@happier-dev/protocol/connect/multiProviderPoolV1');
        const { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
        const { PROFILE_ROWS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, ProfileRowsListResponseV1Schema } = await import('@happier-dev/protocol/profiles/profileRecordV1');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { refreshProfileCatalog } = await import('@/sync/engine/settings/profileCatalogEngine');
        const { createProfileCatalogHttpResponse } = await import('./newSessionScreenModelTestHelpers');
        const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'my-pool-preset',
            name: 'Pooled review', createdAt: 1, updatedAt: 23 });
        const pool = MultiProviderPoolV1Schema.parse({
            id: 'work', label: 'Work', models: [],
            legs: [
                { group: { service: { pluginId: 'happier.provider.openai', localId: 'openai' }, groupId: 'one' },
                    fallback: { agentTarget, modelId: 'gpt-5.2-codex' } },
                { group: { service: { pluginId: 'happier.provider.openai', localId: 'openai' }, groupId: 'two' } },
            ],
        });
        const oldPool = { ...pool, id: 'old-work', legs: [
            { ...pool.legs[0]!, group: { ...pool.legs[0]!.group, groupId: 'old-account-group' } },
        ] };
        const targetKey = 'agent:happier.agent.codex/codex';
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const serviceKey = 'happier.agent.codex/openai-codex';
        const chosenAccount = { source: 'connected' as const, selection: 'profile' as const, profileId: 'chosen' };
        const chosenModel = { v: 1 as const, updatedAt: 1, ref: {
            agentTargetKey: targetKey, providerConnectionId: null, modelId: 'gpt-6-luna',
        } };
        const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
        const { createConnectedPurposeCatalogHttpBoundary } = await import('@/dev/testkit/harness/connectedAccountCatalogBoundary');
        const purposes = createConnectedPurposeCatalogHttpBoundary({ initialValue: {
            v: 1, bindings: [{ purpose: { consumer: agentTarget.identity, purpose: 'primary' },
                target: { kind: 'account', account: { service, accountId: 'inherited' } } }],
        } });
        const credentialProfile = AccountProfileSchema.parse({ id: 'account-a',
            connectedAccountsV4: ['chosen', 'inherited'].map(accountId => ({
                ref: { service, accountId }, revisionSemantics: 'revisioned', credentialRevision: `csr_${'a'.repeat(22)}`,
                status: 'connected', kind: 'oauth', authenticationModeId: 'oauth',
                configurationReady: true, configurationRevision: null, displayName: accountId, providerIdentity: {}, expiresAt: null,
            })),
        });
        const releaseSettings = createDeferred<void>();
        const releaseRetry = createDeferred<void>();
        let firstAttemptOpen = true;
        const settingsRequested = createDeferred<void>();
        const openingKeyHeld = createDeferred<void>();
        const releaseOpeningKey = createDeferred<void>();
        const releaseAgents = createDeferred<void>();
        const releaseAgentSettings = createDeferred<void>();
        const agentSettingsRequested = vi.fn();
        if (choice === 'lateAgentSettings') {
            const { getBundledAgentDeclaration } = await import('@/agents/registry/registryCore');
            const { identity } = getBundledAgentDeclaration('claude')!;
            socketBoundary.lateAgentSettings = { released: releaseAgents.promise, settingsById: { 'late-settings': {
                id: 'late-settings', pluginId: identity.pluginId, version: 1, title: 'Late settings', scope: { kind: 'account' },
                presentation: { sections: [], subagentSections: [] }, target: { kind: 'agent', agent: identity },
                fields: [{ id: 'startMode', kind: 'settings.field', version: '1', valueSchema: { type: 'string' }, valueType: 'string',
                    control: 'text', secretCustody: null, displayKey: 'Start mode', defaultValue: 'standard' }],
            } } };
        }
        const { AsyncLocalStorage } = await import('node:async_hooks');
        const sendAttempt = new AsyncLocalStorage<boolean>();
        let sendSettingsReads = 0;
        onTestFinished(() => {
            settingsKeyDigestBoundary.pause = null;
            releaseOpeningKey.resolve();
            releaseSettings.resolve();
            releaseRetry.resolve();
            releaseAgents.resolve();
            releaseAgentSettings.resolve();
        });
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: true } } } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const rows = (path: string) => createProfileCatalogHttpResponse(path, { profiles: [preset], profileEnabledById: {} });
        const draftId = crypto.randomUUID();
        const address = { kind: 'newSession' as const, draftId };
        let savedDraft: import('@happier-dev/protocol/drafts/sessionDraftsV2').SessionDraftRecordV2 | undefined;
        sessionHttpBoundary = async (url, init) => {
            const { pathname } = new URL(url);
            if (pathname === '/v2/account/settings' && (!init?.method || init.method === 'GET')) {
                if (sendAttempt.getStore() && choice !== 'failure') sendSettingsReads += 1;
                settingsRequested.resolve();
                await releaseSettings.promise;
                if (choice === 'failure') {
                    if (firstAttemptOpen) return new Response(null, { status: 503 });
                    await releaseRetry.promise;
                }
                return Response.json({ content: { t: 'plain', v: {
                    useEnhancedSessionWizard: false,
                    ...(choice === 'lateAgentSettings' ? {} : { multiProviderPoolsV1: [pool, oldPool], defaultMultiProviderPoolIdV1: pool.id }),
                    ...(choice === 'explicit' ? {
                        providerDefaultModelSelectionsByAgentTargetKeyV1: {
                            [targetKey]: { ...chosenModel, ref: { ...chosenModel.ref, modelId: 'gpt-5.2-codex' } },
                        },
                        sessionDefaultPermissionModeByTargetKey: { [targetKey]: 'default' },
                    } : {}),
                } }, version: 3 });
            }
            if (pathname === '/v1/account/plugin-settings/happier.agent.claude' && choice === 'lateAgentSettings') {
                agentSettingsRequested();
                await releaseAgentSettings.promise;
                return Response.json({ status: 'absent' });
            }
            if (pathname === '/v2/account/settings' && init?.method === 'POST' && choice === 'pending') {
                return Response.json({ success: true, version: 4 });
            }
            if (choice === 'explicit') {
                if (pathname === '/v1/account/profile') return Response.json(credentialProfile);
                const purposeResponse = await purposes.handle(url, init);
                if (purposeResponse) return purposeResponse;
            }
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json({ ...features,
                capabilities: { ...features.capabilities, serverIdentity: { serverIdentityId: profiles.getActiveServerSnapshot().serverId } } });
            if (pathname === SESSION_DRAFT_V2_ROUTE_LIST) return Response.json({ items: savedDraft?.content ? [savedDraft] : [] });
            if (pathname === SESSION_DRAFT_V2_ROUTE_READ) {
                const { address: readAddress } = SessionDraftReadRequestV2Schema.parse(JSON.parse(String(init?.body)));
                const record = readAddress.kind === 'newSession' && readAddress.draftId === draftId ? savedDraft : undefined;
                return Response.json(record ? { status: record.content ? 'present' : 'deleted', record } : { status: 'absent' });
            }
            if (pathname === SESSION_DRAFT_V2_ROUTE_MUTATE) {
                const mutation = SessionDraftMutateRequestV2Schema.parse(JSON.parse(String(init?.body)));
                expect(mutation.address).toEqual(address);
                if (mutation.expectedRevision !== (savedDraft?.revision ?? 'absent')) {
                    return Response.json({ status: 'conflict', current: savedDraft ?? { status: 'absent' } });
                }
                savedDraft = { address, content: mutation.content, revision: (savedDraft?.revision ?? 0) + 1,
                    createdAt: 1, updatedAt: Date.now() };
                return Response.json({ status: 'updated', record: savedDraft });
            }
            if (pathname !== PROFILE_RECORD_READ_ROUTE_V1) return rows(pathname) ?? coreHttp(pathname);
            const listed = ProfileRowsListResponseV1Schema.parse(await rows(PROFILE_ROWS_ROUTE_V1)!.json());
            return Response.json({ row: { status: 'present', revision: 17, content: listed.rows[0]!.content }, transferControl: listed.transferControl });
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`versioned-pool-preset-${choice}`, {
            applyConnectionManager: true,
            ...(holdsSettingsKey ? { whileOpeningKeyHeld: openingKeyHeld.promise.then(() => {
                expect(storage.getState().settingsVersion).toBe(choice === 'keySetupWithCache' ? 2 : null);
                releaseOpeningKey.resolve();
            }) } : {}),
            beforeActivateHome: async (home) => {
                const scope = { serverId: profiles.resolveServerProfileScopeId(home), accountId: 'account-a' };
                if (holdsSettingsKey) {
                    const identity = [scope.serverId, scope.accountId].join('\u0000');
                    settingsKeyDigestBoundary.pause = requested => {
                        if (requested !== identity) return;
                        openingKeyHeld.resolve();
                        return releaseOpeningKey.promise;
                    };
                }
                if (choice === 'keySetupWithCache') {
                    saveAccountSettings(scope, settingsParse({
                        useEnhancedSessionWizard: false, multiProviderPoolsV1: [oldPool], defaultMultiProviderPoolIdV1: oldPool.id,
                    }), 2);
                }
                if (choice === 'pending') savePendingAccountSettings(scope, {
                    multiProviderPoolsV1: [pool, oldPool], defaultMultiProviderPoolIdV1: oldPool.id,
                });
            },
        }));
        await arrangeProductionCreateBoundary({
            activeServerId: homeAScopeId, targetServerId: homeAScopeId, useOpeningSettingsScope: holdsSettingsKey,
            operationProtocolCapabilities: { sessionStartProvenance: { protocolVersions: [1, 2] } },
        });
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        if (!holdsSettingsKey) storage.getState().applySettings({
            ...storage.getState().settings, useEnhancedSessionWizard: false,
            ...(choice === 'stale' ? { multiProviderPoolsV1: [oldPool], defaultMultiProviderPoolIdV1: oldPool.id } : {}),
        }, 2);
        routeBoundary.params = { draftId, machineId: 'machine-b', directory: '/workspace/project', spawnServerId: scope.serverId,
            draftServerId: scope.serverId, draftAccountId: scope.accountId };
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'userEdit', draft: {
            input: 'Start a pooled review', selectedMachineId: 'machine-b', selectedPath: '/workspace/project',
            targetServerId: scope.serverId, selectedProfileId: preset.id,
            ...(choice === 'named' ? { multiProviderPoolId: pool.id } : {}),
            selectedSecretId: null, agentType: 'codex', acpSessionModeId: null,
            ...(choice === 'explicit' ? {
                agentTarget, permissionMode: 'read-only' as const, permissionModeExplicit: true,
                modelSelection: chosenModel,
                backendNewSessionOptionStateByTargetKey: { [targetKey]: {
                    connectedServicesBindingsByServiceId: { [serviceKey]: chosenAccount },
                } },
            } : { agentTarget: choice === 'lateAgentSettings'
                ? { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const : null,
                permissionMode: 'default' as const, permissionModeExplicit: false }),
            updatedAt: 1, entryIntent: 'session',
        } });
        // The Project census is separate from the Account Settings read held below.
        const projectRows = await sync!.projectAccountRowsOwnerFor(scope);
        if (!projectRows) throw new Error('Expected the Home’s Project rows owner');
        await projectRows.read();
        await saveForegroundDraft(scope, address);
        await act(async () => refreshProfileCatalog(scope));
        socketBoundary.result = {
            type: 'success', disposition: 'created', sessionId: 'pool-preset-session',
            executionTarget: { serverId: scope.serverId, machineId: 'machine-b' },
            organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
        };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <NewSessionScreen presentation="screen" />
        </InjectedAuthProvider>);
        try {
            const send = 'new-session-composer-send';
            await vi.waitFor(() => expect(screen.findHostByTestId(send)?.props.accessibilityState?.disabled).toBe(false));
            await settingsRequested.promise;
            expect(storage.getState().settingsVersion).toBe(choice === 'keySetup' ? null : 2);
            expect(storage.getState().accountSettingsSyncStatus.lastSyncedAt).toBeNull();
            if (choice === 'stale' || choice === 'keySetupWithCache') expect(storage.getState().settings.defaultMultiProviderPoolIdV1).toBe(oldPool.id);
            const panel = () => screen.findByType(NewSessionSimplePanel).props;
            await vi.waitFor(() => {
                expect(panel().canCreate, screen.getTextContent()).toBe(true);
                expect(panel().agentPending).toBe(false);
            });
            if (holdsSettingsKey) {
                await sendAttempt.run(true, () => screen.pressByTestIdAsync(send));
                await vi.waitFor(() => expect(screen.findByType(AgentInput).props.isSending).toBe(true));
            } else {
                await act(async () => {
                    sendAttempt.run(true, () => panel().handleCreateSession());
                    if (choice === 'omitted') panel().handleCreateSession();
                });
            }
            expect(sessionSpawnCalls()).toHaveLength(0);
            // The press shows as a start throughout the wait.
            const input = () => screen.findByType(AgentInput).props;
            expect(input().isSending).toBe(true);
            expect(screen.findHostByTestId(send)?.props.accessibilityState?.disabled).toBe(true);
            if (choice === 'lateAgentSettings') {
                expect(agentSettingsRequested).not.toHaveBeenCalled();
                releaseAgents.resolve();
                await vi.waitFor(() => expect(agentSettingsRequested).toHaveBeenCalled());
            }
            releaseSettings.resolve();
            if (choice === 'lateAgentSettings') {
                await vi.waitFor(() => expect(storage.getState().accountSettingsSyncStatus.lastSyncedAt).not.toBeNull());
                await flushHookEffects({ cycles: 8, turns: 8 });
                expect(modalBoundary.alert).not.toHaveBeenCalled();
                expect(modalBoundary.confirm).not.toHaveBeenCalled();
                expect(sessionSpawnCalls()).toHaveLength(0);
                expect(input().isSending).toBe(true);
                releaseAgentSettings.resolve();
            }
            if (choice === 'failure') {
                await vi.waitFor(() => expect(screen.findHostByTestId('new-session-start-failure-details')).toBeTruthy());
                expect(composerText(screen.findByType(AgentInput))).toBe('Start a pooled review');
                expect(sessionSpawnCalls()).toHaveLength(0);
                expect(input().isSending).toBe(false);
                expect(screen.getTextContent()).toContain('newSession.accountSettingsUnavailableBody');
                expect(screen.getTextContent()).not.toContain('account_settings_unavailable');
                await screen.pressByTestIdAsync('new-session-start-failure-details');
                expect(modalBoundary.alert).toHaveBeenCalledWith('approvals.technicalDetails',
                    expect.stringContaining('account_settings_unavailable'));
                firstAttemptOpen = false;
                await act(async () => { screen.pressByTestId(send); });
                releaseRetry.resolve();
            }
            await vi.waitFor(() => expect(sessionSpawnCalls()).toHaveLength(1));
            expect(sendSettingsReads).toBe(0);
            if (holdsSettingsKey) expect(storage.getState().settingsVersion).toBe(3);
            const receiver = sessionCreationHttpBoundaries.get(new URL(homeA.serverUrl).origin);
            if (choice === 'explicit') {
                expect(sessionSpawnCalls()[0]?.input).toMatchObject({
                    modelSelection: { ref: { modelId: chosenModel.ref.modelId } },
                    permissionMode: 'read-only',
                    connectedServices: { v: 2, bindingsByServiceId: { [serviceKey]: chosenAccount } },
                });
            } else if (choice === 'lateAgentSettings') {
                expect(sessionSpawnCalls()[0]?.input).toMatchObject({ profileId: preset.id,
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } });
            } else {
                expect(receiver?.requests[0]?.remote.invocation?.sessionCreationDefaults).toMatchObject({
                    multiProviderPool: choice === 'pending' ? oldPool : pool,
                    startProvenance: { profileId: preset.id, profileRevision: { record: 17 }, target: 'account' },
                });
            }
        } finally {
            releaseSettings.resolve();
            releaseRetry.resolve();
            await screen.unmount();
        }
    });

    it('shows the missing program from your Preset at the failed Send and opens that Preset', async () => {
        const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
        const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
        socketBoundary.uninstalledAgentId = 'codex';
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
        const { PROFILE_ROWS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, ProfileRowsListResponseV1Schema } = await import('@happier-dev/protocol/profiles/profileRecordV1');
        const { refreshProfileCatalog } = await import('@/sync/engine/settings/profileCatalogEngine');
        const { createProfileCatalogHttpResponse } = await import('./newSessionScreenModelTestHelpers');
        const missingProgram = '/workspace/tools/missing-codex';
        const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'my-program', name: 'My program',
            extraEnvironmentVariables: [{ name: 'HAPPIER_CODEX_PATH', value: missingProgram }], createdAt: 1, updatedAt: 1 });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const rows = (path: string) => createProfileCatalogHttpResponse(path, { profiles: [preset], profileEnabledById: {} });
        sessionHttpBoundary = async (url, init) => {
            const { pathname, search } = new URL(url);
            if (pathname.startsWith('/v1/artifacts')) return artifacts.handle(`${pathname}${search}`, init);
            if (pathname !== PROFILE_RECORD_READ_ROUTE_V1) return rows(pathname) ?? coreHttp(pathname);
            const listed = ProfileRowsListResponseV1Schema.parse(await rows(PROFILE_ROWS_ROUTE_V1)!.json());
            return Response.json({ row: { status: 'present', revision: 1, content: listed.rows[0]!.content }, transferControl: listed.transferControl });
        };
        accountHttpSettings = { useEnhancedSessionWizard: false };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('missing-preset-program', { applyConnectionManager: true }));
        await arrangeProductionCreateBoundary({ activeServerId: homeAScopeId, targetServerId: homeAScopeId });
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        routeBoundary.params = { draftId, machineId: 'machine-b', directory: '/workspace/project', spawnServerId: scope.serverId,
            draftServerId: scope.serverId, draftAccountId: scope.accountId };
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: 'Keep this draft', selectedMachineId: 'machine-b', selectedPath: '/workspace/project', targetServerId: scope.serverId,
            selectedProfileId: preset.id, selectedSecretId: null, agentType: 'codex', permissionMode: 'default',
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            acpSessionModeId: null, updatedAt: 1, entryIntent: 'session',
        } });
        await act(async () => refreshProfileCatalog(scope));
        socketBoundary.result = { type: 'error', code: 'spawn_failed', retryable: false, launchError: {
            kind: 'launch_error', code: 'profile_launch_unavailable', message: "The program path in Preset My program doesn't exist",
            profileRefusal: { profileId: preset.id, reason: 'profile_program_path_missing' },
        } };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <NewSessionScreen presentation="screen" />
        </InjectedAuthProvider>);
        try {
            const send = 'new-session-composer-send';
            await vi.waitFor(() => expect(screen.findHostByTestId('agent-input-agent-chip')).toBeTruthy());
            await screen.pressByTestIdAsync('agent-input-agent-chip');
            const inventoryKey = serverAccountScopedResourceKey(scope, 'machine-agents', 'machine-b');
            await vi.waitFor(() => {
                const codex = machineAgentInventoryStore.read(inventoryKey).agents.find(agent => agent.agentId === 'codex');
                expect(codex).toMatchObject({ installed: false });
                expect(screen.findHostByTestId(send)?.props.accessibilityState?.disabled).toBe(false);
            });
            await screen.pressByTestIdAsync(send);
            await vi.waitFor(() => expect(sessionSpawnCalls()).toHaveLength(1));
            expect(sessionSpawnCalls()[0]?.input).toMatchObject({ profileId: preset.id });
            const statusText = () => {
                const status = screen.findHostByTestId('agent-input-connection-status-text');
                return status ? screen.getTextContent(status) : '';
            };
            await vi.waitFor(() => expect(statusText()).toContain(missingProgram));
            expect(statusText()).toContain(preset.name);
            expect(statusText()).not.toContain('profile_program_path_missing');
            expect(statusText()).not.toContain('new-session-attempt-');
            expect(composerText(screen.findByType(AgentInput))).toBe('Keep this draft');
            await screen.pressByTestIdAsync('new-session-start-failure-details');
            expect(modalBoundary.alert).toHaveBeenCalledWith('approvals.technicalDetails',
                expect.stringContaining('profile_program_path_missing'));
            await screen.pressByTestIdAsync('new-session-start-failure-edit-preset');
            expect(routeBoundary.push).toHaveBeenCalledWith(expect.objectContaining({
                pathname: '/new/pick/profile-edit', params: expect.objectContaining({ profileId: preset.id, draftId }),
            }));
        } finally { await screen.unmount(); }
    });

    it('admits Page Editor New Session sends only for the checkout that received the words', async () => {
        const { en } = await import('@/text/translations/en');
        const { PageEditorNewSessionAuthoring } = await import('@/components/browser/pageEditor/PageEditorNewSessionAuthoring');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { recordMachineRequestFailed } = await import('@/sync/domains/machines/reachability/machineReachability');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { t } = await import('@/text');
        const inventoryStarted = createDeferred<void>();
        const inventory = createDeferred<void>();
        socketBoundary.cliInventory = () => {
            inventoryStarted.resolve();
            return inventory.promise;
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('page-editor', { applyConnectionManager: true }));
        await arrangeProductionCreateBoundary({ activeServerId: homeAScopeId, targetServerId: homeAScopeId,
            additionalMachine: { id: 'machine-c', host: 'Other computer' } });
        const account = await captureLazyActionAccountContext(homeAScopeId);
        onTestFinished(account.dispose);
        const lifetime = account.accountLifetime;
        const checkout = { serverId: homeAScopeId, machineId: 'machine-b', rootPath: '/workspace/project' };
        const other = { ...checkout, machineId: 'machine-c', rootPath: '/workspace/other' };
        const draftIdentity = {};
        type Authoring = NonNullable<Parameters<React.ComponentProps<typeof PageEditorNewSessionAuthoring>['onChange']>[0]>;
        type Submission = Awaited<ReturnType<Authoring['submit']>>;
        let authoring: Authoring | null = null;
        const onChange = (next: Authoring | null) => { authoring = next; };
        const editor = (target: typeof checkout | null) => <InjectedAuthProvider credentials={{ token: homeAToken }}>
            {target && <PageEditorNewSessionAuthoring lifetime={lifetime} checkout={target} draftIdentity={draftIdentity}
                workspaceRef={{ ...target, id: 'editor-project', createdAtMs: 1 }} onChange={onChange} />}
        </InjectedAuthProvider>;
        const begin = async (text: string, signal = new AbortController().signal) => {
            const owner = authoring;
            if (!owner) throw new Error('Expected the Page Editor authoring owner');
            const receipt: { result?: Submission } = {};
            await act(async () => {
                void owner.submit({ text, structuredInput: { v: 1 }, signal }).then(result => { receipt.result = result; });
            });
            return receipt;
        };
        const nextCreated = (sessionId: string) => {
            socketBoundary.result = { type: 'success', disposition: 'created', sessionId,
                executionTarget: { serverId: homeAScopeId, machineId: checkout.machineId },
                organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'accepted', localId: sessionId } };
        };

        // This visible editor has no focused New Session route or saved Agent.
        screenFocusBoundary.focused = false;
        const screen = await renderScreen(editor(checkout));
        try {
            await vi.waitFor(() => expect(authoring).toMatchObject({ agent: null }));
            await inventoryStarted.promise;
            const cancelled = new AbortController();
            const closed = await begin('Closed page words', cancelled.signal);
            expect(closed.result).toBeUndefined();
            await act(async () => cancelled.abort());
            expect(closed.result).toMatchObject({ kind: 'blocked', errorCode: 'action_account_scope_changed' });
            await screen.update(editor(null));
            await screen.update(editor(checkout));
            await vi.waitFor(() => expect(authoring).toMatchObject({ agent: null }));
            const moved = await begin('Old checkout words');
            await screen.update(editor(other));
            await vi.waitFor(() => expect(moved.result).toMatchObject({ kind: 'blocked', errorCode: 'browser_context_navigation_stale' }));
            await vi.waitFor(() => expect(authoring).toMatchObject({ agent: null }));
            const waitingForOther = await begin('Keep the words for the other computer');
            expect(waitingForOther.result).toBeUndefined();
            await act(async () => {
                recordMachineRequestFailed({ ...lifetime.scope, machineId: other.machineId });
                storage.getState().applyMachines(machineHttpSnapshots.get(new URL(homeA.serverUrl).origin)!
                    .map(machine => machine.id === other.machineId ? { ...machine, active: false, activeAt: 1 } : machine),
                true, { sourceServerId: homeAScopeId });
            });
            const offlineReason = { kind: 'blocked', failure: {
                error: en.machineDetailPage.isolation.outcome.offline({ machine: 'Other computer' }),
            } };
            await vi.waitFor(() => expect(waitingForOther.result).toMatchObject(offlineReason));
            const offline = await begin('Keep these offline words');
            expect(offline.result).toMatchObject(offlineReason);
            await screen.update(editor(checkout));
            await vi.waitFor(() => expect(authoring).toMatchObject({ agent: null }));

            const waiting = await begin('Keep these page editor words');
            expect(waiting.result).toBeUndefined();
            expect(sessionSpawnCalls()).toHaveLength(0);
            nextCreated('page-editor-first');
            inventory.resolve();
            await vi.waitFor(() => expect(waiting.result).toEqual({ kind: 'sent', sessionId: 'page-editor-first' }));
            expect(sessionSpawnCalls()).toHaveLength(1);
            expect(sessionSpawnCalls()[0]?.input).toMatchObject({
                executionTarget: { machineId: checkout.machineId }, initialInput: { text: 'Keep these page editor words' },
            });

            await screen.update(editor(null));
            await screen.update(editor(checkout));
            await vi.waitFor(() => expect(authoring).toMatchObject({ agent: { agentId: expect.any(String) } }));
            nextCreated('page-editor-second');
            const ready = await begin('More page editor words');
            await vi.waitFor(() => expect(ready.result).toEqual({ kind: 'sent', sessionId: 'page-editor-second' }));
            expect(sessionSpawnCalls()).toHaveLength(2);
            expect(sessionSpawnCalls()[1]?.input).toMatchObject({ initialInput: { text: 'More page editor words' } });

        } finally {
            inventory.resolve();
            screenFocusBoundary.focused = true;
            await screen.unmount();
        }
    });

    describe('the worktree of a new Session', () => {
        const directory = '/workspace/project';
        const otherWorktree = '/workspace/project/.dev/worktree/other';
        async function openWorktreeComposer(options: Readonly<{ git: boolean | 'unknown' | 'no commit'; presetCheckout?: 'create_worktree' | 'reuse_workspace';
            accountDefault?: boolean; openingSettings?: true; checkoutCreationDraft?: SessionAuthoringCheckoutCreationDraftV1 | null; listUnread?: true; useProjectCheckout?: true }>) {
            const { writeNewSessionDraftToRepository, readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            const { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
            const { SessionSpawnNewInputV2Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2');
            const { scmRepositoryService } = await import('@/scm/scmRepositoryService');
            const { storage } = await import('@/sync/domains/state/storageStore');
            const coreHttp = await createDraftSurfaceCoreHttpBoundary();
            const { PROFILE_ROWS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, ProfileRowsListResponseV1Schema } = await import('@happier-dev/protocol/profiles/profileRecordV1');
            const { createProfileCatalogHttpResponse } = await import('./newSessionScreenModelTestHelpers');
            const { refreshProfileCatalog } = await import('@/sync/engine/settings/profileCatalogEngine');
            const preset = options.presetCheckout && LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: options.listUnread ? 'unread-preset' : 'own-preset', name: 'Own Preset',
                createdAt: 1, updatedAt: 1, checkout: options.presetCheckout });
            const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
            const settingsRequested = createDeferred<void>();
            const releaseSettings = createDeferred<void>();
            onTestFinished(() => releaseSettings.resolve());
            sessionHttpBoundary = async (url, init) => {
                const parsed = new URL(url);
                if (options.openingSettings && parsed.pathname === '/v2/account/settings' && (!init?.method || init.method === 'GET')) {
                    settingsRequested.resolve();
                    await releaseSettings.promise;
                    return Response.json({ content: { t: 'plain', v: {
                        newSessionDefaultCheckoutModeV1: 'git_worktree',
                    } }, version: 3 });
                }
                if (!preset || parsed.origin !== 'https://home-a-worktree-choice.example.test') return coreHttp(parsed.pathname);
                if (parsed.pathname.startsWith('/v1/artifacts')) return artifacts.handle(`${parsed.pathname}${parsed.search}`, init);
                const rows = (path: string) => createProfileCatalogHttpResponse(path, { profiles: [preset], profileEnabledById: {} });
                if (options.listUnread && parsed.pathname === PROFILE_ROWS_ROUTE_V1) return Response.json({ error: 'unavailable' }, { status: 503 });
                if (parsed.pathname !== PROFILE_RECORD_READ_ROUTE_V1) return rows(parsed.pathname) ?? coreHttp(parsed.pathname);
                const listed = ProfileRowsListResponseV1Schema.parse(await rows(PROFILE_ROWS_ROUTE_V1)!.json());
                return Response.json({ row: { status: 'present', revision: 1, content: listed.rows[0]!.content }, transferControl: listed.transferControl });
            };
            ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('worktree-choice', { applyConnectionManager: true }));
            // The Machine's own answer about the folder.
            const snapshot = options.git === 'unknown' ? null : { projectKey: 'p', fetchedAt: 1,
                repo: { isRepo: Boolean(options.git), rootPath: options.git ? directory : null, backendId: options.git ? 'git' : null, mode: options.git ? '.git' : null, worktrees: options.git ? [{ path: directory, branch: 'main', isCurrent: true, isMain: true }, { path: otherWorktree, branch: 'other', isCurrent: false }] : [] },
                branch: { head: options.git ? 'main' : null, ...(options.git === true ? { headOid: 'a'.repeat(40) } : {}), upstream: null, ahead: 0, behind: 0, detached: false } } as never;
            const read = vi.spyOn(scmRepositoryService, 'fetchSnapshotForMachinePath').mockResolvedValue(snapshot);
            onTestFinished(() => read.mockRestore());
            const scope = { serverId: homeAScopeId, accountId: 'account-a' };
            const draftId = crypto.randomUUID();
            routeBoundary.params = { machineId: 'machine-b', directory, spawnServerId: scope.serverId, draftServerId: scope.serverId, draftAccountId: scope.accountId };
            writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
                input: 'Work on it.', selectedMachineId: 'machine-b', selectedPath: directory, targetServerId: scope.serverId,
                selectedProfileId: preset ? preset.id : null, selectedSecretId: null, agentType: 'codex', permissionMode: 'default',
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                ...(options.checkoutCreationDraft !== undefined ? { checkoutCreationDraft: options.checkoutCreationDraft } : {}),
                acpSessionModeId: null, updatedAt: 1, entryIntent: 'session',
            } });
            const open = () => renderProductionCreateCaller({
                activeServerId: scope.serverId, targetServerId: scope.serverId, draftId,
                ...(options.useProjectCheckout ? { submissionCheckout: { serverId: scope.serverId, machineId: 'machine-b', rootPath: directory } } : {}),
            });
            const settings = { ...storage.getState().settings,
                newSessionDefaultCheckoutModeV1: options.accountDefault ? 'git_worktree' : 'current_path' };
            storage.getState().applySettings(settings as never, 1);
            if (options.openingSettings) {
                const projectRows = await sync!.projectAccountRowsOwnerFor(scope);
                if (!projectRows) throw new Error('Expected the Home’s Project rows owner');
                await projectRows.read();
            }
            const hook = await open();
            await act(async () => storage.getState().applySettings(settings as never, 2));
            await flushHookEffects();
            if (options.git !== 'unknown') await vi.waitFor(() => expect(read).toHaveBeenCalled());
            if (preset && !options.listUnread) await act(async () => refreshProfileCatalog(scope));
            await flushHookEffects();
            const start = async (from: typeof hook, result?: SessionSpawnNewResultV1) => {
                const priorStarts = sessionSpawnCalls().length;
                socketBoundary.result = result ?? { type: 'success', disposition: 'created', sessionId: `created-in-worktree-${priorStarts}`,
                    executionTarget: { serverId: scope.serverId, machineId: 'machine-b' }, organizationPlacement: { folderId: null, tagIds: [] },
                    initialInput: { status: 'accepted', localId: 'original-composer-input' } };
                const submit = options.useProjectCheckout ? from.getCurrent().checkoutSubmission?.submit : readProductionCreateAction(from.getCurrent());
                if (!submit) throw new Error('Expected the composer to admit Send in the Project checkout');
                if (options.openingSettings) {
                    await settingsRequested.promise;
                    await act(async () => { void submit({}); });
                    const startsBeforeSettings = sessionSpawnCalls().length;
                    await act(async () => { releaseSettings.resolve(); });
                    await vi.waitFor(() => expect(sessionSpawnCalls()).toHaveLength(priorStarts + 1));
                    expect(startsBeforeSettings).toBe(priorStarts);
                } else {
                    await act(async () => { await submit({}); });
                }
                await vi.waitFor(() => expect(sessionSpawnCalls()).toHaveLength(priorStarts + 1));
                const calls = sessionSpawnCalls();
                return SessionSpawnNewInputV2Schema.parse(calls.at(-1)?.input);
            };
            return { hook, open, start, readDraft: () => readNewSessionDraftFromRepository({ scope, draftId }) };
        }

        it.each([
            ['a Preset that says New worktree', { git: true, presetCheckout: 'create_worktree' }, 'automatic'],
            ['a Preset sent before the App has read it', { git: true, presetCheckout: 'create_worktree', listUnread: true }, 'automatic'],
            ['the Account default', { git: true, accountDefault: true }, 'automatic'],
            ['the exact Project checkout over the Account default', { git: true, accountDefault: true, useProjectCheckout: true }, 'folder'],
            ['a Preset that keeps the folder, over the Account default', { git: true, accountDefault: true, presetCheckout: 'reuse_workspace' }, 'folder'],
            ['the same folder chosen for this start, over the Account default', { git: true, accountDefault: true, checkoutCreationDraft: null }, 'folder'],
            ['nothing saved', { git: true }, 'folder'],
            ['a folder without Git', { git: false, accountDefault: true, presetCheckout: 'create_worktree' }, 'folder'],
            ['a Git folder without a commit, which a worktree could not start from', { git: 'no commit', accountDefault: true, presetCheckout: 'create_worktree' }, 'folder'],
            ['a folder nobody could read yet', { git: 'unknown', accountDefault: true }, 'automatic'],
        ] as const)('follows %s', async (_label, options, expected) => {
            const composer = await openWorktreeComposer(options);
            try {
                const { checkoutCreationDraft: draft = null } = await composer.start(composer.hook);
                if (expected === 'folder') expect(draft).toBeNull();
                else expect(draft).toMatchObject({ kind: 'git_worktree', baseRef: null, branchMode: 'new' });
                expect(draft?.automatic).toBe(expected === 'automatic' ? true : undefined);
            } finally { await composer.hook.unmount(); }
        });

        it.each([false, true] as const)('uses the rendered checkout after opening Settings (exact Project computer: %s)', async (project) => {
            const composer = await openWorktreeComposer(project
                ? { git: true, openingSettings: true, useProjectCheckout: true }
                : { git: true, openingSettings: true });
            try {
                const renderedCheckout = () => {
                    const model = composer.hook.getCurrent();
                    if (model.variant !== 'simple') throw new Error('Expected the simple composer');
                    return model.simpleProps.checkoutCreationDraft;
                };
                expect(renderedCheckout() ?? null).toBeNull();
                const input = await composer.start(composer.hook);
                if (project) {
                    expect(input.executionTarget).toMatchObject({ machineId: 'machine-b' });
                    expect(input.checkoutCreationDraft ?? null).toBeNull();
                } else {
                    expect(renderedCheckout()).toMatchObject({ kind: 'git_worktree', automatic: true });
                    expect(input.checkoutCreationDraft).toEqual(renderedCheckout());
                }
            } finally { await composer.hook.unmount(); }
        });

        it('sends two distinct New Session starts from the same composer with one untouched worktree suggestion', async () => {
            const composer = await openWorktreeComposer({ git: true, accountDefault: true });
            try {
                const first = await composer.start(composer.hook);
                await act(async () => {
                    const model = composer.hook.getCurrent();
                    const panel = model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
                    panel.setSessionPrompt('A second task in its own worktree.');
                });
                const second = await composer.start(composer.hook);
                expect(first.checkoutCreationDraft).toMatchObject({ automatic: true });
                expect(second.checkoutCreationDraft).toEqual(first.checkoutCreationDraft);
                expect(first.creationKey).toBeTruthy();
                expect(second.creationKey).toBeTruthy();
                expect(first.creationKey).not.toBe(second.creationKey);
            } finally { await composer.hook.unmount(); }
        });

        it.each([
            ['changes the name', 'fix-login'],
            ['uses the worktree that has the name', 'other'],
        ] as const)('explains a taken worktree name above the kept draft, and %s before the next Send', async (_label, displayName) => {
            const { readSessionCreationTargetPreparationResultV1 } = await import('@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1');
            const { findCheckoutChip } = await import('./__tests__/checkoutChipSelectors');
            const { t } = await import('@/text');
            const checkoutCreationDraft = { kind: 'git_worktree', displayName, baseRef: 'main', branchMode: 'new' } as const;
            const composer = await openWorktreeComposer({ git: true, checkoutCreationDraft });
            try {
                const collision = readSessionCreationTargetPreparationResultV1({
                    rpcErrorCode: 'checkout_failed', effectAttempted: false,
                    failureCause: { phase: 'session.target_preparation', errorClass: 'Error', httpStatus: null, errorCode: 'CONFLICTING_WORKTREE' },
                });
                if (collision.ok) throw new Error('Expected a worktree collision at the Machine boundary');
                expect((await composer.start(composer.hook, collision.result)).checkoutCreationDraft).toEqual(checkoutCreationDraft);
                const simple = () => {
                    const model = composer.hook.getCurrent();
                    if (model.variant !== 'simple') throw new Error('Expected the simple composer');
                    return model;
                };
                await vi.waitFor(() => expect(simple().simpleProps.connectionStatus?.text)
                    .toContain(`“${displayName}”`));
                const model = simple();
                expect(model.simpleProps.promptStore.getPrompt()).toBe('Work on it.');
                expect(model.simpleProps.checkoutCreationDraft).toEqual(checkoutCreationDraft);
                expect(composer.readDraft()?.checkoutCreationDraft).toEqual(checkoutCreationDraft);

                const line = model.simpleProps.connectionStatus;
                if (displayName === 'fix-login') {
                    expect(line?.secondaryAction?.label).toBe(t('approvals.technicalDetails'));
                    await act(async () => { line?.action?.onPress(); });
                    const chip = findCheckoutChip(composer.hook.getCurrent());
                    expect(simple().simpleProps.composerPickerRequest).toMatchObject({ kind: 'chip', chipKey: chip?.key });
                    const popover = chip?.collapsedOptionsPopover;
                    if (popover?.presentation !== 'list') throw new Error('Expected the checkout list');
                    await act(async () => { popover.openAt?.onCommitInputValue?.('fix-login-2'); });
                } else {
                    expect(line?.secondaryAction?.label).toBe(t('newSession.worktree.reuseOrCreate.useExisting'));
                    await act(async () => { line?.secondaryAction?.onPress(); });
                }
                await flushHookEffects();
                await vi.waitFor(() => expect(simple().simpleProps.connectionStatus?.text).not.toBe(line?.text));
                expect(simple().simpleProps.promptStore.getPrompt()).toBe('Work on it.');
                const next = await composer.start(composer.hook);
                if (displayName === 'fix-login') {
                    expect(next.checkoutCreationDraft).toEqual({ ...checkoutCreationDraft, displayName: 'fix-login-2' });
                } else {
                    expect(next.checkoutCreationDraft ?? null).toBeNull();
                    expect(composer.readDraft()?.selectedPath ?? otherWorktree).toBe(otherWorktree);
                    expect(JSON.stringify(next)).toContain(otherWorktree);
                }
            } finally { await composer.hook.unmount(); }
        });

        it.each([true, false])('offers useful Task base recovery in the draft (Git=%s)', async (git) => {
            const { createActionExecuteFailureError } = await import('@happier-dev/protocol/actions/actionExecutionResult');
            const { WORKSPACE_NEW_WORKTREE_OPTION_ID } = await import('./screenModel/buildWorktreeSelectionListSteps');
            const { findCheckoutChip, findCheckoutChipOptionFromChip } = await import('./__tests__/checkoutChipSelectors');
            const { t } = await import('@/text');
            const composer = await openWorktreeComposer({ git });
            try {
                socketBoundary.refusal = createActionExecuteFailureError({
                    ok: false, errorCode: 'task_base_unavailable', error: 'task_base_unavailable',
                });
                await composer.start(composer.hook);
                const simple = () => {
                    const model = composer.hook.getCurrent();
                    if (model.variant !== 'simple') throw new Error('Expected the simple composer');
                    return model.simpleProps;
                };
                const project = t('plugins.triage.tasks.give.base.useProject');
                await vi.waitFor(() => expect(simple().connectionStatus?.action?.label).toBe(project));
                expect(simple().connectionStatus?.detailsAction?.label).toBe(t('approvals.technicalDetails'));
                const choose = simple().connectionStatus?.secondaryAction;
                expect(choose?.label).toBe(git ? t('plugins.triage.tasks.give.base.choose') : undefined);
                if (git) {
                    await act(async () => { choose?.onPress(); });
                    expect(simple().composerPickerRequest).toMatchObject({
                        kind: 'chip', openAtOptionId: WORKSPACE_NEW_WORKTREE_OPTION_ID,
                    });
                    const createStep = findCheckoutChipOptionFromChip(
                        findCheckoutChip(composer.hook.getCurrent()), 'worktree:quick-actions', WORKSPACE_NEW_WORKTREE_OPTION_ID,
                    )?.openStep;
                    const local = createStep?.sections.find(section => section.id === 'worktree:branches:local');
                    if (local?.kind !== 'dynamic') throw new Error('Expected the local branches section');
                    const nameStep = local.projectOptions?.([{ id: 'branch:local:walk', label: 'walk' }])[0]?.openStep;
                    const suggested = nameStep?.sections.flatMap(section => section.kind === 'static' ? section.options : [])
                        .find(option => option.id === 'worktree-name-suggested');
                    expect(suggested?.onSelect).toBeTypeOf('function');
                    await act(async () => { await suggested?.onSelect?.(); });
                    await vi.waitFor(() => expect(simple().connectionStatus?.action?.label).not.toBe(project));
                }
            } finally { await composer.hook.unmount(); }
        });

        it('opens Options at the fixed setting a start was refused for, keeps the draft, and tries again from there', async () => {
            const { createLeveledSettingStartErrorV1 } = await import('@happier-dev/protocol/teams/managedDefaults');
            const composer = await openWorktreeComposer({ git: true });
            const simple = () => {
                const model = composer.hook.getCurrent();
                if (model.variant !== 'simple') throw new Error('Expected the simple composer');
                return model.simpleProps;
            };
            const renderOptions = () => {
                const render = simple().agentInputExtraActionChips?.find(chip => chip.controlId === 'options')?.collapsedContentPopover?.renderContent;
                if (typeof render !== 'function') throw new Error('Expected the Options list');
                return <>{render({ requestClose: () => {}, maxHeight: 560 })}</>;
            };
            try {
                socketBoundary.refusal = createLeveledSettingStartErrorV1({ status: 'repair_required', source: 'team', groupConflict: false,
                    lock: { organization: 'Little Kiln' } }, 'coordinationBigWork');
                await composer.start(composer.hook);
                await vi.waitFor(() => expect(simple().composerPickerRequest).toMatchObject({ kind: 'chip', chipKey: 'new-session-options' }));
                expect(simple().promptStore.getPrompt()).toBe('Work on it.');
                expect(simple().connectionStatus?.action).toBeUndefined();
                const asked = simple().composerPickerRequest?.key;
                const options = await renderScreen(renderOptions());
                expect(options.findByTestId('before-start.coordinationBigWork.why')).toBeTruthy();

                const starts = sessionSpawnCalls().length;
                socketBoundary.refusal = null;
                await options.pressByTestIdAsync('before-start.coordinationBigWork.tryAgain');
                await vi.waitFor(() => expect(sessionSpawnCalls()).toHaveLength(starts + 1));
                // Closing the list or drawing the page again doesn't open it by itself.
                expect(simple().composerPickerRequest?.key).toBe(asked);
                await options.unmount();
            } finally { await composer.hook.unmount(); }
        });

        it.each([
            ['an existing worktree', ['other'], otherWorktree],
            ['the folder itself again', ['other', 'main'], directory],
        ] as const)('starts in %s picked over a Preset that says New worktree', async (_label, picks, expected) => {
            const { findCheckoutChip, findCheckoutChipOptionFromChip } = await import('./__tests__/checkoutChipSelectors');
            const composer = await openWorktreeComposer({ git: true, presetCheckout: 'create_worktree' });
            try {
                await vi.waitFor(() => expect(composer.hook.getCurrent()).toMatchObject({ simpleProps: { checkoutCreationDraft: { kind: 'git_worktree' } } }));
                for (const pick of picks) {
                    const chip = findCheckoutChip(composer.hook.getCurrent());
                    const option = pick === 'main' ? findCheckoutChipOptionFromChip(chip, 'worktree:quick-actions', 'current_path')
                        : findCheckoutChipOptionFromChip(chip, 'worktree:existing', `checkout:${otherWorktree}`);
                    await act(async () => { await option!.onSelect!(); });
                    await flushHookEffects();
                }
                await vi.waitFor(() => expect(composer.readDraft()?.selectedPath).toBe(expected));
                expect((await composer.start(composer.hook)).checkoutCreationDraft ?? null).toBeNull();
            } finally { await composer.hook.unmount(); }
        });

        it('keeps the choice made for one start when its draft is opened again, and never saves the default as one', async () => {
            const composer = await openWorktreeComposer({ git: true, accountDefault: true });
            let reopened: typeof composer.hook | undefined;
            try {
                await vi.waitFor(() => expect(composer.hook.getCurrent()).toMatchObject({ simpleProps: { checkoutCreationDraft: { kind: 'git_worktree' } } }));
                expect(composer.readDraft()?.checkoutCreationDraft).toBeUndefined();
                await act(async () => { const model = composer.hook.getCurrent(); if (model.variant === 'simple') model.simpleProps.setCheckoutCreationDraft(null); });
                await flushHookEffects();
                await composer.hook.unmount();
                expect(composer.readDraft()?.checkoutCreationDraft).toBeNull();
                reopened = await composer.open();
                await flushHookEffects();
                expect((await composer.start(reopened)).checkoutCreationDraft ?? null).toBeNull();
            } finally { await reopened?.unmount(); }
        });
    });

    it.each(['allowed', 'not allowed'] as const)('schedules on a cloud preset for an account without a machine (cloud runs %s)', async cloudRuns => {
        const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const { managedMachinePresetOrigin } = await import('@/sync/domains/state/newSessionManagedMachineDraft');
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const automations = createWorkflowAutomationHttpBoundary();
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const launch = { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'Box', choices: {} };
        const preset = createPlainManagedMachinePresetFixture({ id: 'box', homeId: 'srv_home_a_cloud_schedule', revision: 2, name: 'Box', launch,
            owner: { kind: 'account', accountId: 'account-a' },
            ...(cloudRuns === 'allowed' ? { hostedProviderSecretRef: { resourceId: 'key', resourceRevision: 1 } } : {}) });
        sessionHttpBoundary = async (url, init) => {
            const parsed = new URL(url);
            if (parsed.origin === 'https://home-a-cloud-schedule.example.test') {
                if (parsed.pathname === '/v1/machines/presets/get') return Response.json({ kind: 'found', preset });
                if (parsed.pathname.startsWith('/v1/artifacts')) return artifacts.handle(`${parsed.pathname}${parsed.search}`, init);
                const response = await automations.handle(parsed, init);
                if (response) return response;
            }
            return coreHttp(parsed.pathname);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('cloud-schedule', { applyConnectionManager: true }));
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const clientId = crypto.randomUUID();
        routeBoundary.params = { spawnServerId: scope.serverId, draftServerId: scope.serverId, draftAccountId: scope.accountId };
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: 'Read the release notes.', selectedMachineId: null, selectedPath: '',
            selectedProfileId: null, selectedSecretId: null, agentType: 'codex', permissionMode: 'default',
            targetServerId: scope.serverId, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            // Chosen through a machine pool: the schedule keeps the preset the pool led to.
            managedMachineSelection: { deferredAuthorPreset: true, archiveEffect: 'keep',
                selection: { kind: 'preset', homeId: preset.homeId, id: preset.id, revision: 2, poolId: 'cloud-pool' },
                presetContentOverride: { content: { t: 'plain', v: { v: 1, name: 'Box', launch } } },
                presetOrigin: { ...managedMachinePresetOrigin(preset.opened), name: 'Box' } },
            acpSessionModeId: null, updatedAt: 1, entryIntent: 'session',
            automationDraft: { enabled: true, name: '', description: '', creationMode: 'composer', pendingAutomationId: clientId,
                triggers: [{ clientId, definition: { kind: 'schedule', enabled: true,
                    schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1-5', everyMs: null, timezone: 'Europe/Zurich' } } }] },
        } });
        const hook = await renderProductionCreateCaller({ activeServerId: scope.serverId, draftId });
        const readProps = () => {
            const model = hook.getCurrent();
            return model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
        };
        try {
            await vi.waitFor(() => expect(hook.getCurrent().managedMachineDraft?.selection?.selection).toMatchObject({ id: 'box' }));
            if (cloudRuns === 'not allowed') {
                // Only a computer of the person could make this one, so the line leads to the preset that decides it.
                await vi.waitFor(() => expect(readProps().automationStatus?.status).toEqual({ kind: 'needs', missing: 'cloud_runs_required' }));
                expect(readProps().automationSubmit?.disabled).toBe(true);
                await act(async () => readProps().automationStatus?.onOpenPreset?.());
                expect(JSON.stringify(routeBoundary.push.mock.lastCall?.[0])).toContain('box');
                return;
            }
            await vi.waitFor(() => expect({ disabled: readProps().automationSubmit?.disabled, status: readProps().automationStatus?.status })
                .toEqual({ disabled: false, status: undefined }));
            await act(async () => { await readProps().automationSubmit?.submit(); });
            await vi.waitFor(() => expect(readProps().automationStatus?.status, JSON.stringify(readProps().automationStatus?.status)).toMatchObject({ kind: 'created' }));
            expect(automations.creates).toMatchObject([{ enabled: true, triggers: [{ trigger: { kind: 'schedule', enabled: true } }],
                executionRecipe: { workflow: { v: { workspace: { directory: '~',
                    sessionPlacement: { kind: 'preset', homeId: preset.homeId, presetId: 'box' } } } } } }]);
            // No computer of the person is named anywhere in the saved schedule.
            expect(automations.creates[0]?.assignments ?? []).toEqual([]);
            expect(JSON.stringify(automations.creates)).not.toContain('machineId');
            const [definition] = artifacts.list();
            expect(JSON.parse(artifacts.readPlainBody(definition!.id)!)).toMatchObject({ definition: { defaults: {
                agentTarget: { identity: { localId: 'codex' } }, conversation: { kind: 'fresh' } } } });
            expect(sessionSpawnCalls()).toHaveLength(0);
        } finally { await hook.unmount(); }
    });

    it.each([false, true])('exposes and retains the separate follow-up after Create automation (remove: %s)', async (removeFollowUp) => {
        const { NEW_SESSION_TRIGGERS_CHIP_KEY } = await import('../newSessionActionChipPlacements');
        const { SessionSpawnNewInputV2Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2');
        const { createWorkflowAutomationHttpBoundary } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const automations = createWorkflowAutomationHttpBoundary();
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = async (url, init) => {
            const parsed = new URL(url);
            if (parsed.origin === 'https://home-a-f18-mixed.example.test') {
                if (parsed.pathname.startsWith('/v1/artifacts')) return artifacts.handle(`${parsed.pathname}${parsed.search}`, init);
                const response = await automations.handle(parsed, init);
                if (response) return response;
            }
            return coreHttp(parsed.pathname);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('f18-mixed', { applyConnectionManager: true }));
        const { writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        routeBoundary.params = {
            machineId: 'machine-b', directory: '/workspace/project', spawnServerId: scope.serverId,
            draftServerId: scope.serverId, draftAccountId: scope.accountId,
            backendTargetKey: 'agent:happier.agent.codex/codex',
        };
        writeNewSessionDraft({ scope, draftId, materializationIntent: 'userEdit', patch: {
            text: 'Read the release notes.', selectedPath: '/workspace/project',
            authoring: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                profileId: null, executionTarget: { kind: 'machine', target: { serverId: scope.serverId, machineId: 'machine-b' } } },
        } });
        const hook = await renderProductionCreateCaller({ activeServerId: scope.serverId, targetServerId: scope.serverId, draftId });
        const readProps = () => {
            const model = hook.getCurrent();
            return model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
        };
        const openAutomation = async () => {
            const open = readProps().agentInputExtraActionChips?.find(
                chip => chip.key === NEW_SESSION_TRIGGERS_CHIP_KEY)?.renderCollapsedPopover;
            if (!open) throw new Error('Expected the mounted composer Automations chip');
            return renderScreen(<>{open({ anchorRef: React.createRef(), onRequestClose: () => {} })}</>);
        };
        try {
            const prompt = 'Read the release notes.';
            await act(async () => readProps().setSessionPrompt(prompt));
            expect(readProps().composerDocument?.readCurrentDocumentSnapshot()?.text).toBe(prompt);
            const followUp = await openAutomation();
            try {
                await followUp.pressByTestIdAsync('new-session-automation-in');
                await vi.waitFor(() => expect(followUp.findHostByTestId('new-session-automation-in:here')).not.toBeNull());
                await followUp.pressByTestIdAsync('new-session-automation-in:here');
                await vi.waitFor(() => expect(followUp.findHostByTestId('new-session-automation-then')).not.toBeNull());
                await act(async () => followUp.changeTextByTestId('new-session-automation-then', 'Summarize what changed.'));
                await followUp.pressByTestIdAsync('new-session-automation-add');
            } finally { await followUp.unmount(); }
            const composeSchedule = async (action: 'editor' | 'add') => {
                const schedule = await openAutomation();
                try {
                    await schedule.pressByTestIdAsync('new-session-triggers-add');
                    expect(schedule.findHostByTestId('new-session-automation-add')).not.toBeNull();
                    await schedule.pressByTestIdAsync('new-session-automation-in');
                    await vi.waitFor(() => expect(schedule.findHostByTestId('new-session-automation-in:new')).not.toBeNull());
                    await schedule.pressByTestIdAsync('new-session-automation-in:new');
                    expect(schedule.findHostByTestId('new-session-automation-then')).toBeNull();
                    expect(schedule.findHostByTestId('new-session-automation-add')?.props.disabled).not.toBe(true);
                    if (!removeFollowUp) {
                        await schedule.pressByTestIdAsync('new-session-automation-when');
                        await vi.waitFor(() => expect(schedule.findHostByTestId('new-session-automation-when:weekly')).not.toBeNull());
                        await schedule.pressByTestIdAsync('new-session-automation-when:weekly');
                        await vi.waitFor(() => expect(schedule.findHostByTestId('new-session-automation-weekday')).not.toBeNull());
                        await schedule.pressByTestIdAsync('new-session-automation-weekday');
                        await vi.waitFor(() => expect(schedule.findHostByTestId('new-session-automation-weekday:4')).not.toBeNull());
                        await schedule.pressByTestIdAsync('new-session-automation-weekday:4');
                        await act(async () => schedule.changeTextByTestId('new-session-automation-time', '14:17'));
                    }
                    await schedule.pressByTestIdAsync(`new-session-automation-${action}`);
                } finally { await schedule.unmount(); }
            };
            const expectedSchedule = { kind: 'schedule', enabled: true, schedule: removeFollowUp
                ? { kind: 'cron' } : { kind: 'cron', scheduleExpr: '17 14 * * 4' } };
            if (!removeFollowUp) {
                const { readNewSessionAutomationHandoffSeed } = await import('@/sync/domains/workflows/newSessionAutomationHandoffSeed');
                await composeSchedule('editor');
                const route = routeBoundary.push.mock.lastCall?.[0] as { pathname: string; params: { newSessionDraftSeedId: string } };
                expect(route).toMatchObject({ pathname: '/workflows/new', params: { newSessionDraftSeedId: expect.any(String) } });
                const seed = readNewSessionAutomationHandoffSeed(route.params.newSessionDraftSeedId,
                    { serverId: homeAScopeId, accountId: 'account-a' });
                expect(seed?.triggers).toMatchObject([{ definition: expectedSchedule }]);
                expect(automations.creates).toHaveLength(0);
            }
            await composeSchedule('add');

            expect({ disabled: readProps().automationSubmit?.disabled,
                status: readProps().automationStatus?.status }).toEqual({ disabled: false, status: undefined });
            const mixed = await openAutomation();
            try {
                expect(mixed.findHostByTestId('new-session-trigger-draft:0')).not.toBeNull();
                expect(mixed.getTextContent()).toContain('Summarize what changed.');
            } finally { await mixed.unmount(); }

            await act(async () => { await readProps().automationSubmit?.submit(); });
            await vi.waitFor(() => expect(readProps().automationStatus?.status).toMatchObject({ kind: 'created' }));
            expect([...automations.rows.values()]).toMatchObject([{ workflowDefinitionId: expect.any(String),
                enabled: true, lastRunAt: null, triggers: [expectedSchedule] }]);
            expect(socketBoundary.fetches.mock.calls.filter(([url, method]) => method === 'POST'
                && /\/runs(?:\/|$)/u.test(new URL(url).pathname))).toEqual([]);
            expect(automations.creates).toHaveLength(1);
            expect(sessionSpawnCalls()).toHaveLength(0);
            expect(readProps().automationSubmit).toBeUndefined();
            const retained = await openAutomation();
            try {
                expect(retained.getTextContent()).toContain('Summarize what changed.');
                if (removeFollowUp) {
                    await retained.pressByTestIdAsync('new-session-trigger-draft:0-more');
                    await vi.waitFor(() => expect(retained.findHostByTestId('new-session-trigger-draft:0-remove')).not.toBeNull());
                    await retained.pressByTestIdAsync('new-session-trigger-draft:0-remove');
                }
            } finally { await retained.unmount(); }

            await act(async () => readProps().setSessionPrompt('Start a separate session.'));
            socketBoundary.result = {
                type: 'success', disposition: 'created', sessionId: 'created-after-automation',
                executionTarget: { serverId: homeAScopeId, machineId: 'machine-b' },
                organizationPlacement: { folderId: null, tagIds: [] },
                initialInput: { status: 'accepted', localId: 'separate-session-input' },
            };
            await act(async () => { void readProductionCreateAction(hook.getCurrent())(); });
            await vi.waitFor(() => expect(sessionSpawnCalls()).toHaveLength(1));
            const birth = SessionSpawnNewInputV2Schema.parse(sessionSpawnCalls()[0]?.input);
            expect(birth.initialInput?.text).toBe('Start a separate session.');
            expect(birth.initialTriggers ?? []).toMatchObject(removeFollowUp ? [] : [{
                trigger: { kind: 'sessionLifecycle', events: ['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'] },
                target: { kind: 'inline', definition: { blocks: [{ document: { text: 'Summarize what changed.' } }] } },
            }]);
            expect(birth.initialTriggers ?? []).toHaveLength(removeFollowUp ? 0 : 1);
            expect(automations.creates).toHaveLength(1);
        } finally { await hook.unmount(); }
    });

    it('keeps the draft after its first action is declined', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('', { applyConnectionManager: true }));
        await waitForReceivedAccountSettings();
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const sessionId = 'created-for-review';
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { readActionFailureEnvelope } = await import('@happier-dev/protocol/actions/executor/actionFailureEnvelope');
        const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const review = vi.fn(async () => ({
            ok: false as const, errorCode: 'no_changes_in_scope', error: 'There are no changes to review.', effectAttempted: false,
        }));
        const reviewHttp = await createExternalActionAccountHttpBoundary({
            serverUrl: homeA.serverUrl, serverIdentityId: homeA.serverIdentityId!, accountId: scope.accountId,
            machineId: 'machine-b', sessionId, tokenEpoch: 1, actionId: 'review.start',
            custodian: { accountId: scope.accountId, displayName: 'Machine owner' }, accessClass: 'full',
            failure: readActionFailureEnvelope, execute: review,
        });
        const row = createPlainSessionCurrentProjectionRecordFixture({
            id: sessionId, metadata: { path: '/workspace/project', machineId: 'machine-b', host: 'home-b-machine' },
        });
        sessionHttpBoundary = (url, init) => {
            const target = new URL(url);
            if (target.pathname === `/v2/sessions/${sessionId}`) return Response.json({ session: row });
            if (target.pathname.startsWith('/v1/actions/review.start')) return reviewHttp.handle(target, init);
            return null;
        };
        routeBoundary.params = { machineId: 'machine-b', directory: '/workspace/project', spawnServerId: scope.serverId };
        const text = '/h.review Review this workspace.';
        const promptStack = [{ id: 'session.instructions', ref: { kind: 'doc', serverId: scope.serverId, artifactId: 'review-context' },
            enabled: true, required: true, placement: 'system_append' }] as const;
        writeNewSessionDraftToRepository({ scope, draftId, materializationIntent: 'seeded', draft: {
            input: text, promptStack: [...promptStack],
            selectedMachineId: 'machine-b', selectedPath: '/workspace/project', targetServerId: scope.serverId,
            selectedProfileId: null, selectedSecretId: null, agentType: 'codex', backendTarget: { kind: 'backend', backendId: 'codex' },
            permissionMode: 'default', acpSessionModeId: null, updatedAt: 1,
        } });
        const hook = await renderProductionCreateCaller({ activeServerId: scope.serverId, targetServerId: scope.serverId, draftId });
        try {
            socketBoundary.result = {
                type: 'success', disposition: 'created', sessionId,
                executionTarget: { serverId: scope.serverId, machineId: 'machine-b' },
                organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
            };
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({ input: text, promptStack });
            modalBoundary.alert.mockClear();
            await act(async () => { await readProductionCreateAction(hook.getCurrent())(); });

            expect(sessionSpawnCalls(), JSON.stringify(modalBoundary.alert.mock.calls)).toHaveLength(1);
            expect(review, JSON.stringify(modalBoundary.alert.mock.calls)).toHaveBeenCalledOnce();
            expect(modalBoundary.alert).toHaveBeenCalledOnce();
            expect(modalBoundary.alert.mock.calls[0]?.[1]).toBe('reviewWalkthrough.detail.noChangesToReview');
            expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({ input: text, promptStack });
        } finally {
            await hook.unmount();
        }
    });

    it.each(['startAnother', 'open'] as const)('opens a waiting %s launch from another Home using only its Session list row', async afterSend => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({
            version: 1, activeTargetKind: 'group', activeTargetId: 'both',
            groups: [{ id: 'both', name: 'Both', serverIds: [homeAScopeId, homeBScopeId] }],
        });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { useNewSessionBackgroundLaunchStatus } = await import('../components/useNewSessionBackgroundLaunchStatus');
        const { newSessionBackgroundLaunches } = await import('../modules/newSessionBackgroundLaunches');
        const sessionId = `waiting-on-home-b-${afterSend}`;
        const terminal = createDeferred<Response>();
        const hydration = createDeferred<Response>();
        const observingTerminal = vi.fn();
        const hydratingSession = vi.fn();
        sessionHttpBoundary = async (url) => {
            const { origin, pathname } = new URL(url);
            if (origin === homeB.serverUrl && pathname === '/v1/actions/action.operations.get/execution-authorization') {
                observingTerminal();
                return await terminal.promise;
            }
            if (origin === homeB.serverUrl && pathname === `/v2/sessions/${sessionId}`) {
                hydratingSession();
                return await hydration.promise;
            }
            return null;
        };
        socketBoundary.result = {
            type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId,
            operation: { serverId: homeBScopeId, machineId: 'machine-b', operationId: `${sessionId}-operation` },
        };
        const target = { machineId: 'machine-b', directory: '/workspace/project', spawnServerId: homeBScopeId };
        const openSession = vi.fn();
        const launchHandOffRef = { current: null as (() => void) | null };
        const createHook = await renderProductionCreateCaller({
            activeServerId: homeAScopeId, targetServerId: homeBScopeId,
            operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1, 2, 3] } },
            launchHandOffRef,
            dockedHost: {
                kind: 'docked', params: target, demanded: true, createdSessionPresentation: 'inPlace',
                setParams: () => {}, openDraft: () => {}, onHandedOff: () => {}, onOpenStartedSession: openSession,
            },
        });
        const line = await renderHook(() => useNewSessionBackgroundLaunchStatus({ openSession, openDraft: () => {} }));
        const readStatus = () => {
            if (afterSend === 'startAnother') return line.getCurrent();
            const model = createHook.getCurrent();
            return (model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer).connectionStatus;
        };
        let creating: Promise<void> | undefined;
        function publishListRow(serverId: string, waiting: boolean) {
            const row = buildSessionListRenderableFromSession(createSessionFixture({
                id: sessionId, serverId, active: true,
                agentState: waiting ? { requests: { setup: {
                    kind: 'permission', tool: 'Bash', arguments: {}, createdAt: 10,
                } } } : null,
            }));
            storage.getState().applyServerScopedSessionListRows(serverId, [row], { source: 'rowOnly', mode: 'append' });
        }
        try {
            await act(async () => {
                creating = readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip', afterSend });
            });
            await vi.waitFor(() => expect(afterSend === 'startAnother' ? observingTerminal : hydratingSession).toHaveBeenCalled());
            expect(storage.getState().profileScope).toEqual({ serverId: homeAScopeId, accountId: 'account-a' });
            expect(sessionSpawnCalls()).toMatchObject([{ serverUrl: homeB.serverUrl, token: homeBToken }]);
            await act(async () => { publishListRow(homeAScopeId, true); });
            expect(readStatus()).toMatchObject({
                text: afterSend === 'startAnother' ? 'sessionDrafts.startingInBackground' : 'newSession.startingSession',
            });
            expect(readStatus()?.action).toBeUndefined();

            await act(async () => { publishListRow(homeBScopeId, true); });
            expect(storage.getState().sessions[sessionId]).toBeUndefined();
            expect(readStatus()?.text).toBe('approvals.waitingForYou');
            act(() => readStatus()?.action?.onPress());
            const href = new URL(openSession.mock.calls[0]?.[0], 'https://test.invalid');
            expect(href.pathname).toBe(`/session/${sessionId}`);
            expect(href.searchParams.get('serverId')).toBe(homeBScopeId);

            if (afterSend === 'open') {
                await act(async () => { launchHandOffRef.current?.(); });
                expect(line.getCurrent()?.text).toBe('approvals.waitingForYou');
                act(() => line.getCurrent()?.action?.onPress());
                expect(openSession).toHaveBeenLastCalledWith(openSession.mock.calls[0]?.[0]);
                expect(openSession).toHaveBeenCalledTimes(2);
            }
        } finally {
            hydration.resolve(Response.json({ error: 'forbidden' }, { status: 403 }));
            terminal.resolve(Response.json({ error: 'action_operation_result_unavailable' }, { status: 403 }));
            await act(async () => { await creating; });
            await line.unmount();
            await createHook.unmount();
            newSessionBackgroundLaunches.resetForTests();
        }
    });

    it('opens the committed Session with its exact file draft when the first reply is lost while two launch requests overlap', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        const draftId = crypto.randomUUID();
        routeBoundary.params = { draftId, draftServerId: homeBScopeId, draftAccountId: 'account-b' };
        const createHook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId, draftId });
        const { getSessionDraftSnapshot, getSessionComposerDraftSnapshot, captureSessionDraftCurrentness, getOrCreateSessionMessagingDraftMutationAttempt, writeNewSessionDraft } =
            await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const { readSessionAttachmentDrafts, resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } =
            await import('@/components/sessions/attachments/sessionAttachmentDraftStore');
        const { readAttachmentDraftSourceId } = await import('@/components/sessions/attachments/attachmentDraftModel');
        const { loadAttachmentDraftsForKey } = await import('@/components/sessions/attachments/attachmentDraftMemoryStore');
        const { attachRecoverableAttachmentDrafts } = await import('@/components/sessions/attachments/recoverableAttachmentDrafts');
        const draftText = 'Read the original note';
        const scope = { serverId: homeBScopeId, accountId: 'account-b' };
        const sessionId = 'created-with-lost-first-reply';
        const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const record = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId,
            metadata: { path: '/workspace/project', machineId: 'machine-b', host: 'home-b-machine' } });
        sessionHttpBoundary = url => new URL(url).pathname === `/v2/sessions/${sessionId}`
            ? Response.json({ session: record }) : null;
        const address = { kind: 'session' as const, sessionId };
        const newSessionDraft = { kind: 'newSession' as const, draftId };
        writeNewSessionDraft({ scope, draftId, patch: { text: draftText }, materializationIntent: 'userEdit' });
        const submittedComposerCurrentness = captureSessionDraftCurrentness({ scope, address: newSessionDraft,
            fieldIds: ['composer.text', 'composer.mentions', 'composer.attachments'] });
        const nextText = 'This was typed while setup held Send';
        writeNewSessionDraft({ scope, draftId, patch: { text: nextText }, materializationIntent: 'userEdit' });
        const attachment = { id: 'notes', source: { kind: 'memory' as const, bytes: new Uint8Array([110, 111, 116, 101]),
            name: 'notes.txt', mimeType: 'text/plain' }, status: 'pending' as const };
        const attachmentHandle = { v: 1 as const, sessionId, id: 'issued-note' };
        let startedLocalId: string | undefined;
        const lostReply = createDeferred<void>();
        try {
            socketBoundary.result = {
                type: 'success', disposition: 'created', sessionId,
                executionTarget: { serverId: scope.serverId, machineId: 'machine-b' },
                organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
            };
            const afterCreated: NonNullable<import('./useCreateNewSession').HandleCreateSessionOptions['afterCreated']> =
                async ({ launchAttempt }) => {
                    startedLocalId = launchAttempt.firstTurnLocalId;
                    await lostReply.promise;
                    throw attachRecoverableAttachmentDrafts(new Error('First message reply was lost'), {
                        draftText, attachmentDrafts: [{ ...attachment, status: 'uploaded', attachmentHandle,
                            uploadedPath: 'notes.txt', uploadedSizeBytes: attachment.source.bytes.length }],
                    });
                };
            const send = () => readProductionCreateAction(createHook.getCurrent())({
                initialMessage: 'skip', afterCreated, submittedComposerCurrentness, deferredTemplateFirstMessage: { text: draftText, drafts: [attachment] },
            });
            let first!: Promise<void>;
            await act(async () => { first = send(); });
            await vi.waitFor(() => expect(startedLocalId).toBeTruthy());
            let duplicate!: Promise<void>;
            await act(async () => { duplicate = send(); });
            await act(async () => { lostReply.resolve(); await Promise.all([first, duplicate]); });
            expect(sessionSpawnCalls()).toHaveLength(1);
            expect(getSessionComposerDraftSnapshot(scope, newSessionDraft)?.composer.text.value).toBe(nextText);
            expect(getSessionDraftSnapshot(scope, address)?.localSupplement.undeliveredFirstMessage)
                .toMatchObject({ localId: startedLocalId, attachmentSourceIds: ['notes'] });
            expect(getSessionComposerDraftSnapshot(scope, address)?.composer.text.value).toBe(draftText);
            const attachmentScope = resolveSessionAttachmentDraftScope({ ...scope, sessionId });
            await loadAttachmentDraftsForKey(sessionAttachmentDraftKey(attachmentScope));
            const retainedFiles = readSessionAttachmentDrafts(attachmentScope);
            expect(retainedFiles).toMatchObject([{ id: attachment.id, source: attachment.source, attachmentHandle }]);
            const href = routeBoundary.replace.mock.calls.find(([value]) => typeof value === 'string'
                && new URL(value, 'https://happier.invalid').pathname === `/session/${sessionId}`)?.[0];
            expect(href).toBeDefined();
            expect(new URL(String(href), 'https://happier.invalid').searchParams.get('serverId')).toBe(scope.serverId);
            expect(getOrCreateSessionMessagingDraftMutationAttempt({
                scope, sessionId, currentness: captureSessionDraftCurrentness({ scope, address }),
                intent: { kind: 'send', target: sessionId }, hasLocalPictureDrafts: false,
                attachmentSourceIds: retainedFiles.map(readAttachmentDraftSourceId),
            })?.localId).toBe(startedLocalId);
        } finally {
            lostReply.resolve();
            await createHook.unmount();
        }
    });

    it('preserves the creator after an accepted spawn when attachment follow-up fails', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        const createHook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId });
        try {
            socketBoundary.result = {
                type: 'success', disposition: 'created', sessionId: 'created-with-follow-up',
                executionTarget: { serverId: homeBScopeId, machineId: 'machine-b' },
                organizationPlacement: { folderId: null, tagIds: [] },
                initialInput: { status: 'notRequested' },
            };
            const afterCreated = vi.fn(async () => { throw new Error('Attachment follow-up failed'); });
            socketBoundary.emits.mockClear();
            modalBoundary.alert.mockClear();
            await act(async () => {
                await readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip', afterCreated });
            });
            expect(sessionSpawnCalls()).toHaveLength(1);
            expect(afterCreated).toHaveBeenCalledOnce();
            expect(routeBoundary.replace).not.toHaveBeenCalled();
            const model = createHook.getCurrent();
            const props = model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
            expect(props.pendingLaunchAttempt?.createdSessionId).toBe('created-with-follow-up');
            // The launch dialogs (bb1d0686417) forward the optional buttons argument, undefined here.
            expect(modalBoundary.alert).toHaveBeenCalledWith('common.error', 'Attachment follow-up failed', undefined);
        } finally {
            await createHook.unmount();
        }
    });

    it.each([false, true])('presents a typed pool refusal from Machine RPC through the production composer recovery owner (launcher retired=%s)', async (retired) => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'group', activeTargetId: 'pool-homes',
            groups: [{ id: 'pool-homes', name: 'Pool Homes', serverIds: [homeAScopeId, homeBScopeId] }] });
        const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        await updateEffectiveHomeViewState(() => profiles.loadHomeViewState()!, { scope: 'tab' });
        const { ConnectedAccountCatalogRowReadResponseV1Schema } = await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
        const targetHome = profiles.getServerProfileById(homeBScopeId)!;
        sessionHttpBoundary = (url) => new URL(url).origin === new URL(targetHome.serverUrl).origin
            && new URL(url).pathname === '/v1/account/entity-rows/connected-accounts/purposes'
            ? Response.json(ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
                content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [{
                    purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' },
                    target: { kind: 'group', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'pool' },
                }] } } },
            })) : null;
        let recoveryDraftId = crypto.randomUUID();
        let createHook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId, draftId: recoveryDraftId });
        try {
            const model = createHook.getCurrent();
            const props = model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
            await act(async () => { props.promptStore.setPrompt('Continue with another connected account'); });
            // A draft that inherits its Agent keeps no Agent target for the Connected account choice to hang from
            // when the retained draft is read back, so this recovery journey selects its Agent explicitly.
            const agentControls = () => { const current = createHook.getCurrent(); return current.variant === 'simple' ? current.simpleProps : current.wizardProps.agent; };
            const codexOption = agentControls().agentPickerOptions?.find(option => option.id.includes('codex'));
            if (!codexOption || !agentControls().onAgentPickerSelect) throw new Error('Expected the available Codex picker option');
            await act(async () => { agentControls().onAgentPickerSelect?.(codexOption.id); });
            const { getConnectedAccountCatalogValue } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
            await vi.waitFor(() => expect(getConnectedAccountCatalogValue({ serverId: homeBScopeId, accountId: 'account-b' }, 'purposes'))
                .toMatchObject({ status: 'ready', stale: false, value: { bindings: [expect.objectContaining({ target: { kind: 'group',
                    service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'pool' } })] } }));
            await flushHookEffects();
            const { SessionSpawnNewResultV1Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1');
            socketBoundary.result = SessionSpawnNewResultV1Schema.parse({
                type: 'error', code: 'spawn_failed', retryable: false,
                launchError: { kind: 'launch_error', code: 'no_eligible_member', message: 'No eligible pool member',
                    connectedAccountPool: { serviceId: 'happier.agent.codex/openai-codex', excluded: [
                        { profileId: 'needs-sign-in', reason: 'auth_invalid' }, { profileId: 'empty', reason: 'quota_exhausted' },
                    ] } },
            });
            // The pool supplies the account, and the composer supplies the required model.
            const selectModel = agentControls().setModelMode;
            if (!selectModel) throw new Error('Missing model selection action');
            await act(async () => { selectModel('gpt-6-luna'); });
            socketBoundary.emits.mockClear();
            modalBoundary.alert.mockClear();
            await act(async () => { await readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip' }); });
            const alert = modalBoundary.alert.mock.calls.at(-1);
            expect(alert?.[1], JSON.stringify({ alerts: modalBoundary.alert.mock.calls,
                stack: modalBoundary.alertStacks.at(-1), methods: socketBoundary.emits.mock.calls.map(([request]) => request.payload?.method),
            })).toContain('connectedServicesPool.startUnavailable');
            expect(alert?.[2]).toEqual(expect.arrayContaining([
                expect.objectContaining({ text: 'connectionStatus.summary.signInAgain', onPress: expect.any(Function) }),
                expect.objectContaining({ text: 'connectedServicesPool.useAnotherAccount', onPress: expect.any(Function) }),
            ]));
            expect(sessionSpawnCalls()).toHaveLength(1);
            const { SessionSpawnNewInputV2Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2');
            // The Account default belongs to the start on the computer; only the person's own pick travels with the request.
            const inherited = SessionSpawnNewInputV2Schema.parse(sessionSpawnCalls()[0]?.input);
            expect(inherited).toMatchObject({ executionTarget: { serverId: homeBScopeId, machineId: 'machine-b' } });
            expect(inherited.connectedServices).toBeUndefined();
            const recoveryButtons = alert?.[2] as Array<{ text: string; onPress?: () => void }>;
            await act(async () => {
                recoveryButtons.find(button => button.text === 'connectedServicesPool.useAnotherAccount')?.onPress?.();
                await vi.waitFor(() => expect(modalBoundary.show).toHaveBeenCalled());
            });
            const sheet = modalBoundary.show.mock.calls.at(-1)?.[0] as import('@/modal/types').CustomModalConfig;
            const sheetProps = sheet.props as import('@/components/settings/connectedServices/setup/ConnectedServiceSetupModal').ConnectSheetContentProps;
            if (retired) await createHook.unmount();
            await act(async () => { sheetProps.onResult({ kind: 'selected', account: {
                service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'another-account',
            } }); });
            await flushHookEffects();
            if (retired) {
                const destination = routeBoundary.push.mock.calls.at(-1)?.[0] as { pathname: string; params: { draftId: string } } | undefined;
                expect(destination).toMatchObject({ pathname: '/new', params: { draftId: expect.any(String) } });
                const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
                const { buildNewSessionAuthoringDraftFromPersistedDraft } = await import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters');
                const retained = readNewSessionDraftFromRepository({ scope: { serverId: homeAScopeId, accountId: 'account-a' }, draftId: destination!.params.draftId });
                expect(retained).toBeTruthy();
                expect(buildNewSessionAuthoringDraftFromPersistedDraft(retained!).connectedServices?.bindingsByServiceId['happier.agent.codex/openai-codex'])
                    .toMatchObject({ source: 'connected', profileId: 'another-account' });
                recoveryDraftId = destination!.params.draftId;
                createHook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId, draftId: recoveryDraftId });
                await flushHookEffects();
            }
            await act(async () => { await readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip' }); });
            expect(SessionSpawnNewInputV2Schema.parse(sessionSpawnCalls().at(-1)?.input)).toMatchObject({
                connectedServices: { v: 2, bindingsByServiceId: {
                    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'another-account' },
                } },
            });
            await createHook.unmount();
            const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            const { buildNewSessionAuthoringDraftFromPersistedDraft, buildNewSessionTempDataFromAuthoringDraft } = await import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters');
            const { buildNewSessionConfigurationDraft } = await import('@/components/sessions/authoring/draft/sessionConfigurationSeed');
            const scope = { serverId: homeAScopeId, accountId: 'account-a' };
            const selected = readNewSessionDraftFromRepository({ scope, draftId: recoveryDraftId });
            expect(selected).toBeTruthy();
            const authoring = buildNewSessionAuthoringDraftFromPersistedDraft(selected!);
            expect(authoring.connectedServices?.bindingsByServiceId['happier.agent.codex/openai-codex'])
                .toMatchObject({ source: 'connected', profileId: 'another-account' });
            writeNewSessionDraftToRepository({ scope, draftId: recoveryDraftId,
                draft: buildNewSessionConfigurationDraft(buildNewSessionTempDataFromAuthoringDraft({
                    draft: { ...authoring, connectedServices: null }, machineId: 'machine-b',
                })) });
            createHook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId, draftId: recoveryDraftId });
            await flushHookEffects();
            await act(async () => { await readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip' }); });
            expect(sessionSpawnCalls().at(-1)?.input).not.toHaveProperty('connectedServices');
        } finally { await createHook.unmount(); }
    });

    it('keeps typed Provider refusal and retry scoped to the selected Home', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({
            version: 1, activeTargetKind: 'group', activeTargetId: 'provider-homes',
            groups: [{ id: 'provider-homes', name: 'Provider Homes', serverIds: [homeAScopeId, homeBScopeId] }],
        });
        const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        await updateEffectiveHomeViewState(() => profiles.loadHomeViewState()!, { scope: 'tab' });
        const createHook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId });
        try {
            const [{ createProviderErrorV1}, { SessionSpawnNewResultV1Schema}] = await Promise.all([import('@happier-dev/protocol/providers/errors'), import('@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1')]);
            const providerError = createProviderErrorV1('provider_not_enabled_on_machine', {
                connectionId: 'pc_provider', machineId: 'machine-b',
            });
            socketBoundary.result = SessionSpawnNewResultV1Schema.parse({
                type: 'error', code: 'spawn_failed', retryable: providerError.retryable, providerError,
            });
            expect(socketBoundary.result).toHaveProperty('providerError', providerError);
            socketBoundary.emits.mockClear();
            const readSpawnRequests = sessionSpawnCalls;
            modalBoundary.alert.mockClear();
            await act(async () => { await readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip' }); });
            const refused = createHook.getCurrent();
            const refusedProps = refused.variant === 'simple' ? refused.simpleProps : refused.wizardProps.footer;
            expect(refusedProps.providerLaunchError).toEqual(providerError);
            expect(modalBoundary.alert).not.toHaveBeenCalled();
            await act(async () => {
                refusedProps.retryProviderLaunch?.();
                await vi.waitFor(() => expect(readSpawnRequests()).toHaveLength(2));
            });
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { createMachineFixture } = await import('@/dev/testkit');
            const homeAMachine = createMachineFixture({ id: 'machine-b' });
            await act(async () => { storage.getState().applyMachines([homeAMachine], true, { sourceServerId: homeAScopeId }); });
            const current = createHook.getCurrent();
            const currentProps = current.variant === 'simple' ? current.simpleProps : current.wizardProps.footer;
            const renderPicker = currentProps.machinePopover?.renderContent;
            if (typeof renderPicker !== 'function') throw new Error('Missing Machine picker renderer');
            const picker = renderPicker({ maxHeight: 560, requestClose: () => {} });
            await selectMountedComposerMachine(picker, homeAToken, homeAMachine, homeAScopeId);
            const retargeted = createHook.getCurrent();
            const retargetedProps = retargeted.variant === 'simple' ? retargeted.simpleProps : retargeted.wizardProps.footer;
            expect(retargetedProps.providerLaunchError).toBeNull();
            await act(async () => { refusedProps.retryProviderLaunch?.(); });
            expect(readSpawnRequests()).toHaveLength(2);
        } finally {
            await createHook.unmount();
        }
    });

    it.each(['add', 'clear', 'deleted', 'cross-home'] as const)('prepares captured Space membership at the chosen Home before Session birth (%s)', async mode => {
        const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
        resetScopedMachineTransportCacheForTests();
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`space-birth-${mode}`, { applyConnectionManager: true }));
        await arrangeHomeB();
        const catalogScope = { serverId: homeAScopeId, accountId: 'account-a' };
        const destination = mode === 'cross-home' ? { serverId: homeBScopeId, accountId: 'account-b' } : catalogScope;
        const ordinaryTags = ['ordinary-label'];
        const spaceMembership = { spaceId: 'space-a', spaceSettingsTarget: catalogScope };
        const { CollectionSpacesV1Schema, createDefaultCollectionSpaceV1 } = await import('@happier-dev/protocol/collections/spaces/collectionSpacesV1');
        const catalog = CollectionSpacesV1Schema.parse({ v: 1, spaces: [{ ...createDefaultCollectionSpaceV1('sessionWork'),
            id: 'space-a', name: 'Captured Space', membership: { mode: 'filter_or_manual' as const,
                tags: [{ ...destination, tagId: 'space-tag-b' }] } },
            { ...createDefaultCollectionSpaceV1('sessionWork'), id: 'space-b', name: 'Later sidebar selection' }] });
        accountHttpSettings = { collectionSpacesV1: catalog };
        const { storage } = await import('@/sync/domains/state/storageStore');
        // The Account's own read brings the Spaces, so no late first read can replace them.
        await sync!.refreshAccountSettingsFromServer(2, catalogScope);
        expect(storage.getState().settings.collectionSpacesV1.spaces.map(space => space.id)).toEqual(['space-a', 'space-b']);
        const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const createdSession = createPlainSessionCurrentProjectionRecordFixture({ id: `space-birth-${mode}`,
            metadata: { path: '/workspace/project', machineId: 'machine-b', host: 'home-b-machine' } });
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        sessionHttpBoundary = async (url, init) => {
            const path = new URL(url).pathname;
            if (path === `/v2/sessions/${createdSession.id}`) return Response.json({ session: createdSession });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults,
                id: new URL(url).origin === new URL(homeB.serverUrl).origin ? 'account-b' : 'account-a' });
            // The existing transport fixture owns the exact-Home Machine rows and their encryption material.
            if (path.startsWith('/v1/machines')) return null;
            if (path !== '/v2/session-organization') return coreHttp(path) ?? createEmptyAccountBootstrapHttpResponse(path, init);
            return Response.json({ snapshot: { schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [],
                orderEntries: [], labels: [], tagAssignments: [], tags: [{ tagId: 'space-tag-b', tagKey: 'space-tag-b',
                    sortKey: null, display: { t: 'plain', v: { kind: 'space_membership', ...spaceMembership } },
                    archivedAt: null, createdAt: 1, updatedAt: 1 }, ...ordinaryTags.map(tagId => ({ tagId, tagKey: tagId,
                    sortKey: null, display: { t: 'plain', v: { label: 'Ordinary label' } },
                    archivedAt: null, createdAt: 1, updatedAt: 1 }))] } });
        };
        const { selectCollectionSpace } = await import('@/sync/domains/session/listing/sessionListSpaces');
        expect(await selectCollectionSpace(catalogScope, 'sessionWork', 'space-a')).toBeUndefined();
        const draftId = await captureOrdinaryEntrySpaceDraft(catalogScope, () => selectCollectionSpace(catalogScope, 'sessionWork', 'space-b'));
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const seeded = readNewSessionDraftFromRepository({ scope: catalogScope, draftId: draftId! });
        if (!seeded) throw new Error('Expected the seeded draft');
        writeNewSessionDraftToRepository({ scope: catalogScope, draftId: draftId!,
            draft: { ...seeded, selectedMachineId: 'machine-b', selectedPath: '/workspace/project',
                organizationPlacement: { folderId: null, tagIds: mode === 'cross-home' ? [] : ordinaryTags } } });
        if (mode === 'deleted') {
            accountHttpSettings = { collectionSpacesV1: { v: 1, spaces: [] } };
            storage.getState().applySettingsLocal({ collectionSpacesV1: { v: 1, spaces: [] } });
        }
        if (mode === 'cross-home') await selectHomeView({
            version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [],
        });
        const { fetchAndApplySessionOrganizationSnapshot } = await import('@/sync/ops/sessionOrganization');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const createHook = await renderProductionCreateCaller({ activeServerId: homeAScopeId,
            targetServerId: destination.serverId, draftId: draftId! });
        try {
            // A Home that is not in focus is read through its own Account's connection.
            const destinationAccount = await captureLazyActionAccountContext(destination.serverId);
            try {
                await fetchAndApplySessionOrganizationSnapshot({ credentials: destinationAccount.credentials,
                    serverId: destinationAccount.serverId, requestAtEndpoint: destinationAccount.request, request: { includeTags: true } });
            } finally { destinationAccount.dispose(); }
            if (destination.serverId === homeAScopeId) {
                // Publish the real HTTP Machine key before a cleared Space skips membership preparation.
                await act(async () => { await sync!.refreshMachinesThrottled({ staleMs: 0 }); });
            }
            const { getConnectedAccountCatalogValue } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
            await vi.waitFor(() => expect(getConnectedAccountCatalogValue(destination, 'purposes')).toMatchObject({ status: 'ready', stale: false }));
            await flushHookEffects();
            expect(createHook.getCurrent()).toMatchObject({ spaceMembership });
            if (mode === 'clear') await act(async () => { createHook.getCurrent().setSpaceMembership!(null); });
            await act(async () => {
                const model = createHook.getCurrent();
                if (model.variant !== 'simple') throw new Error('Expected the real simple composer');
                model.simpleProps.setSessionPrompt('Work captured in Space A');
            });
            if (mode === 'cross-home') {
                // Ordinary tags are chosen on the destination Home; the captured Space remains owned by A.
                const readOrdinaryTag = () => {
                    const model = createHook.getCurrent();
                    const props = model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
                    const chip = props.agentInputExtraActionChips?.find(candidate => candidate.key === 'organization-tags');
                    return chip?.collapsedOptionsPopover?.rootStep?.sections.flatMap(section => section.kind === 'static' ? section.options : [])
                        .find(option => option.id === 'ordinary-label');
                };
                await vi.waitFor(() => expect(readOrdinaryTag()).toBeDefined());
                await act(async () => { readOrdinaryTag()?.onSelect?.(); });
            }
            socketBoundary.result = { type: 'success', disposition: 'created', sessionId: createdSession.id,
                executionTarget: { serverId: destination.serverId, machineId: 'machine-b' },
                organizationPlacement: { folderId: null, tagIds: mode === 'clear' ? ordinaryTags : [...ordinaryTags, 'space-tag-b'] },
                initialInput: { status: 'notRequested' } };
            socketBoundary.emits.mockClear();
            await act(async () => { await readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip' }); });
            if (mode === 'deleted') {
                expect(sessionSpawnCalls()).toHaveLength(0);
                expect(readNewSessionDraftFromRepository({ scope: catalogScope, draftId: draftId! })?.spaceMembership).toEqual(spaceMembership);
                return;
            }
            expect(sessionSpawnCalls(), JSON.stringify({
                alerts: modalBoundary.alert.mock.calls,
                exceptions: observabilityBoundary.capture.mock.calls.map(([error]) => error instanceof Error ? error.stack : error),
                requests: socketBoundary.fetches.mock.calls,
            })).toHaveLength(1);
            expect(sessionSpawnCalls()[0]).toMatchObject({ serverUrl: mode === 'cross-home' ? homeB.serverUrl : homeA.serverUrl,
                input: { organizationPlacement: { folderId: null,
                    tagIds: mode === 'clear' ? ordinaryTags : [...ordinaryTags, 'space-tag-b'] } } });
            const createdRoute = new URL(String(routeBoundary.replace.mock.calls[0]?.[0]), 'https://happier.invalid');
            expect(createdRoute.pathname).toBe(`/session/${createdSession.id}`);
            expect(createdRoute.searchParams.get('serverId')).toBe(destination.serverId);
        } finally { await createHook.unmount(); }
    });

    it('prepares captured Space membership from the real temporary launch input before artifact acquisition', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const { CollectionSpacesV1Schema, createDefaultCollectionSpaceV1 } = await import('@happier-dev/protocol/collections/spaces/collectionSpacesV1');
        // The Home already holds the Spaces when its settings are first read.
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('temporary-space-capture', { applyConnectionManager: true,
            beforeActivateHome: async home => {
                accountHttpSettings = { collectionSpacesV1: CollectionSpacesV1Schema.parse({ v: 1, spaces: [
                    { ...createDefaultCollectionSpaceV1('sessionWork'), id: 'temporary-captured-space', membership: { mode: 'manual_only',
                        tags: [{ serverId: profiles.resolveServerProfileScopeId(home), accountId: 'account-a', tagId: 'temporary-space-tag' }],
                    } },
                    { ...createDefaultCollectionSpaceV1('sessionWork'), id: 'temporary-later-space' },
                ] }) };
            } }));
        routeBoundary.params = {};
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const spaceMembership = { spaceId: 'temporary-captured-space', spaceSettingsTarget: scope };
        const { storage } = await import('@/sync/domains/state/storageStore');
        await vi.waitFor(() => expect(storage.getState().settings.collectionSpacesV1.spaces).toHaveLength(2));
        const { SessionOrganizationSnapshotResponseSchema } = await import('@happier-dev/protocol/sessions/organization/snapshot');
        const organization = SessionOrganizationSnapshotResponseSchema.parse({ snapshot: {
            schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], orderEntries: [], labels: [], tagAssignments: [],
            tags: [{ tagId: 'temporary-space-tag', tagKey: 'temporary-space-tag', sortKey: null,
                display: { t: 'plain', v: { kind: 'space_membership', ...spaceMembership } }, archivedAt: null, createdAt: 1, updatedAt: 1 }],
        } });
        sessionHttpBoundary = url => {
            const path = new URL(url).pathname;
            return path === '/v2/session-organization' ? Response.json(organization) : coreHttp(path);
        };
        const { selectCollectionSpace } = await import('@/sync/domains/session/listing/sessionListSpaces');
        const selectSpace = (spaceId: string) => selectCollectionSpace(scope, 'sessionWork', spaceId);
        expect(await selectSpace(spaceMembership.spaceId)).toBeUndefined();
        const draftId = await captureOrdinaryEntrySpaceDraft(scope, async () => {
            expect(await selectSpace('temporary-later-space')).toBeUndefined();
        });
        const { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const captured = readNewSessionDraftFromRepository({ scope, draftId });
        if (!captured) throw new Error('Expected the captured temporary draft');
        expect(captured.spaceMembership).toEqual(spaceMembership);
        const executionTarget = { kind: 'temporary_computer', serverId: scope.serverId,
            artifactTarget: 'linux-x64', workspace: { kind: 'choose_on_endpoint' } } as const;
        writeNewSessionDraftToRepository({ scope, draftId, draft: { ...captured, executionTarget,
            selectedMachineId: null, selectedPath: null, organizationPlacement: { folderId: null, tagIds: ['temporary-ordinary-label'] } } });
        const hook = await renderProductionCreateCaller({ activeServerId: scope.serverId, draftId });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().temporaryComputerLaunch?.scope).toEqual(scope));
            const model = hook.getCurrent();
            const launch = model.temporaryComputerLaunch;
            if (!launch?.scope) throw new Error('Expected the real temporary launch input');
            expect(launch.committedTarget).toEqual(executionTarget);
            expect(launch.input).toMatchObject({ serverId: scope.serverId, draftId });
            expect(model.spaceMembership).toEqual(spaceMembership);
            const retained = readNewSessionDraftFromRepository({ scope, draftId });
            if (!retained?.organizationPlacement) throw new Error('Expected ordinary temporary placement');
            const { prepareNewSessionSpaceMembership } = await import('../organization/prepareNewSessionSpaceMembership');
            await expect(prepareNewSessionSpaceMembership({ spaceMembership: model.spaceMembership,
                organizationPlacement: retained.organizationPlacement, scope: launch.scope })).resolves.toEqual({
                folderId: null, tagIds: ['temporary-ordinary-label', 'temporary-space-tag'],
            });
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.spaceMembership).toEqual(spaceMembership);
        } finally { await hook.unmount(); }
    });

    it('remembers a path when creation targets the hydrated settings Home', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        await profiles.setActiveServerId(homeBScopeId, { scope: 'device' });
        await profiles.setActiveServerId(homeBScopeId, { scope: 'tab' });
        // Remembered folders are an Account row, so this Home needs its connection.
        const { syncSwitchServer } = await import('@/sync/sync');
        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        await syncSwitchServer(null);
        await restoreConnectionToActiveServer({ token: homeBToken });
        routeBoundary.params = { machineId: 'machine-b', directory: '/same-home/project', spawnServerId: homeBScopeId };
        const createHook = await renderProductionCreateCaller({ activeServerId: homeBScopeId, accountId: 'account-b', targetServerId: homeBScopeId });
        try {
            const { storage } = await import('@/sync/domains/state/storageStore');
            await act(async () => {
                await storage.getState().activateSettingsScope({ serverId: homeBScopeId, accountId: 'account-b' });
                storage.getState().applySettings(storage.getState().settings, 1);
            });
            socketBoundary.emits.mockClear();
            await act(async () => { await readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip' }); });
            expect(sessionSpawnCalls()).toHaveLength(1);
            await vi.waitFor(() => expect(storage.getState().authoringMemory.recentMachinePaths[0]).toEqual({ machineId: 'machine-b', path: '/same-home/project' }));
        } finally {
            await createHook.unmount();
        }
    });

    it('keeps a pending screen attachment through Machine picker autosave and ordinary removal', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('pending-screen-picker'));
        const { seedAndOpenNewSession } = await import('../newSessionSeedComposer');
        const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const scope = { serverId: homeAScopeId, accountId: 'account-a' };
        const draftId = crypto.randomUUID();
        const currentUiContext = { navigation: { area: 'sessions', screen: 'tab.sessions', title: 'Sessions' }, commands: [] };
        expect(seedAndOpenNewSession({ scope, seed: { currentUiContext }, createDraftId: () => draftId,
            isCurrent: () => true, navigateToNewSession: () => {},
        }).kind).toBe('opened');
        const seeds = readNewSessionDraftFromRepository({ scope, draftId })?.composerAttachmentSeeds;
        expect(seeds).toHaveLength(1);
        const machines = ['first-machine', 'other-machine'].map(id => createMachineFixture({ id,
            metadata: { host: id, platform: 'linux', homeDir: '/workspace' } }));
        machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, machines);
        storage.getState().applyMachines(machines, true, { sourceServerId: homeAScopeId });
        routeBoundary.params = { draftId, spawnServerId: homeAScopeId, machineId: 'first-machine' };
        const hook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, draftId });
        const readProps = () => {
            const model = hook.getCurrent();
            return model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
        };
        const readComposer = () => {
            const composer = readProps().composerDocument;
            if (!composer) throw new Error('Missing mounted Composer');
            return composer;
        };
        const selectMachine = async (machine: Machine) => {
            const renderPicker = readProps().machinePopover?.renderContent;
            if (typeof renderPicker !== 'function') throw new Error('Missing Machine picker');
            const picker = renderPicker({ maxHeight: 560, requestClose: () => {} });
            await selectMountedComposerMachine(picker, homeAToken, machine, homeAScopeId);
            await hook.rerender();
            await vi.waitFor(() => expect(readNewSessionDraftFromRepository({ scope, draftId })?.selectedMachineId).toBe(machine.id));
        };
        try {
            expect(readComposer().attachmentRowItems).toMatchObject([{ kind: 'badge', label: 'Sessions' }]);
            expect(readComposer().readCurrentDocumentSnapshot()?.attachments).toMatchObject([{ availability: { status: 'unavailable' } }]);
            const otherMachine = machines[1];
            if (!otherMachine) throw new Error('Missing other Machine');
            // Observe the actual debounced write before checking pending custody.
            await selectMachine(otherMachine);
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.composerAttachments).toMatchObject([{ key: 'current-screen' }]);
            expect(readComposer().attachmentRowItems).toMatchObject([{ kind: 'badge', label: 'Sessions' }]);
            await act(async () => readComposer().attachmentRowItems[0]?.onRemove?.());
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.composerAttachmentSeeds).toBeUndefined();
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.composerAttachments ?? []).toEqual([]);
            expect(readComposer().attachmentRowItems).toEqual([]);
            const firstMachine = machines[0];
            if (!firstMachine) throw new Error('Missing first Machine');
            await selectMachine(firstMachine);
            expect(readNewSessionDraftFromRepository({ scope, draftId })?.composerAttachmentSeeds).toBeUndefined();
            expect(readComposer().attachmentRowItems).toEqual([]);
        } finally { await hook.unmount(); }
    });

    it('sends a repeated Home suggestion in its folder after manually choosing another folder', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        sessionHttpBoundary = async url => coreHttp(new URL(url).pathname);
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('home-suggestion', { applyConnectionManager: true }));
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        await arrangeProductionCreateBoundary({ activeServerId: homeAScopeId, targetServerId: homeBScopeId });
        const { HubComposerSection } = await import('@/components/hub/composer/HubComposerSection');
        const { HubComposerSuggestions } = await import('@/components/hub/composer/suggestions/HubComposerSuggestions');
        const { NewSessionComposerCard } = await import('../components/NewSessionComposerCard');
        const { NewSessionShellHostProvider } = await import('../navigation/newSessionEntry');
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const machine = storage.getState().machineListByServerId[homeBScopeId]?.find(candidate => candidate.id === 'machine-b');
        if (!machine) throw new Error('Missing Home B Machine');
        routeBoundary.params = {};
        const navigation = { push: routeBoundary.push, replace: routeBoundary.replace, back: () => {} };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/', focused: true, isFocused: () => true, visible: true, navigation }}>
                <NewSessionShellHostProvider><HubComposerSection suggestions="tiles" /></NewSessionShellHostProvider>
            </DestinationInstanceContext.Provider>
        </InjectedAuthProvider>);
        const composer = (): React.ComponentProps<typeof NewSessionComposerCard>['panelProps'] =>
            screen.root.findByType(NewSessionComposerCard).props.panelProps;
        type SuggestionFill = Parameters<NonNullable<React.ComponentProps<typeof HubComposerSuggestions>['onFill']>>[0];
        const suggestionComponent = 'type' in HubComposerSuggestions && typeof HubComposerSuggestions.type === 'function'
            ? HubComposerSuggestions.type
            : HubComposerSuggestions;
        const fill = (suggestion: SuggestionFill) => act(async () => {
            const onFill: (value: SuggestionFill) => void = screen.root.findByType(suggestionComponent).props.onFill;
            onFill(suggestion);
        });
        const suggestion = { prompt: 'Review recent changes', placement: { directory: '/workspace/suggested', machineId: machine.id, serverId: homeBScopeId } };
        const chooseFolder = () => act(async () => {
            const changeDirectory = composer().onChangeDirectory;
            if (!changeDirectory) throw new Error('Missing folder selection');
            await changeDirectory('/workspace/manual');
        });
        try {
            await fill(suggestion);
            await vi.waitFor(() => expect(composer().selectedPath).toBe(suggestion.placement.directory));
            await chooseFolder();
            expect(composer().selectedPath).toBe('/workspace/manual');
            await fill({ prompt: 'Review local caches', placement: null });
            expect(composer().promptStore.getPrompt()).toBe('Review local caches');
            expect(composer().selectedPath).toBe('/workspace/manual');
            const renderPicker = composer().machinePopover?.renderContent;
            if (typeof renderPicker !== 'function') throw new Error('Missing Machine picker');
            await selectMountedComposerMachine(renderPicker({ maxHeight: 560, requestClose: () => {} }), homeAToken, machine, homeBScopeId);
            expect(composer().selectedPath).toBe('/workspace/manual');

            await fill(suggestion);
            expect(composer().selectedPath).toBe(suggestion.placement.directory);
            await chooseFolder();
            expect(composer().selectedPath).toBe('/workspace/manual');
            await fill(suggestion);
            expect(composer().promptStore.getPrompt()).toBe(suggestion.prompt);
            await act(async () => { await composer().handleCreateSession({ initialMessage: 'skip' }); });
            expect(sessionSpawnCalls()).toHaveLength(1);
            expect(sessionSpawnCalls()[0]?.input).toMatchObject({
                executionTarget: { serverId: homeBScopeId, machineId: machine.id },
                directory: { kind: 'path', path: suggestion.placement.directory },
            });
        } finally {
            await screen.unmount();
        }
    });

    it('applies an embedded host suggestion to its own draft and writes placement back to the host', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({ version: 1, activeTargetKind: 'server', activeTargetId: homeBScopeId, groups: [] });
        // Home embeds the surface: the route it sits on carries no New Session params at all.
        routeBoundary.params = {};
        const { NewSessionEmbeddedHostProvider, mergeNewSessionHostParams } = await import('../navigation/newSessionHost');
        const hostWrites: Array<Readonly<Record<string, unknown>>> = [];
        let fillSuggestion: ((text: string) => void) | undefined;
        function EmbeddedHost(props: Readonly<{ children?: React.ReactNode }>) {
            const [params, setParamsState] = React.useState<Record<string, string | string[] | undefined>>({
                machineId: 'machine-b',
                directory: '/embedded/project',
                spawnServerId: homeBScopeId,
            });
            const host = React.useMemo(() => ({
                params,
                setParams: (patch: Readonly<Record<string, unknown>>) => {
                    hostWrites.push(patch);
                    setParamsState((current) => ({ ...mergeNewSessionHostParams(current, patch) }));
                },
                openDraft: () => undefined,
                onHandedOff: () => undefined,
                demanded: true,
            }), [params]);
            fillSuggestion = (text) => host.setParams({ suggestedPrompt: text });
            return <NewSessionEmbeddedHostProvider host={host}>{props.children}</NewSessionEmbeddedHostProvider>;
        }
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().activateProfileScope({ serverId: homeAScopeId, accountId: 'account-a' });
        await storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applySettings(storage.getState().settings, 1);
        storage.getState().applyMachines([
            createMachineFixture({
                id: 'machine-b',
                metadata: { host: 'home-b-machine', platform: 'linux', happyCliVersion: '0.0.0-test', happyHomeDir: '/workspace/.happy', homeDir: '/workspace' },
            }),
        ], true, { sourceServerId: homeBScopeId });
        const draftId = crypto.randomUUID();
        const createHook = await renderHook(
            () => useNewSessionScreenModel({ draftId }),
            { wrapper: EmbeddedHost },
        );
        try {
            // The surface is placed from the host's params: Home B, its machine and the host's folder.
            const placed = createHook.getCurrent();
            expect(placed.variant).toBe('simple');
            if (placed.variant !== 'simple') throw new Error('Embedded surface must be the composer');
            expect(placed.simpleProps.targetServerId).toBe(homeBScopeId);
            expect(placed.simpleProps.selectedMachineId).toBe('machine-b');
            expect(placed.simpleProps.selectedPath).toBe('/embedded/project');
            const suggestion = 'Find Happier storage I can safely review';
            await act(async () => fillSuggestion?.(suggestion));
            expect(placed.simpleProps.promptStore.getPrompt()).toBe(suggestion);
            await act(async () => placed.simpleProps.setSessionPrompt('Review local caches only'));
            await createHook.rerender();
            expect(placed.simpleProps.promptStore.getPrompt()).toBe('Review local caches only');
            await act(async () => fillSuggestion?.(suggestion));
            expect(placed.simpleProps.promptStore.getPrompt()).toBe(suggestion);

            // Choosing a Machine is a placement write: it lands in the host, and the route stays untouched.
            const model = createHook.getCurrent();
            const props = model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
            const renderPicker = props.machinePopover?.renderContent;
            if (typeof renderPicker !== 'function') throw new Error('Missing Machine picker renderer');
            const picker = renderPicker({ maxHeight: 560, requestClose: () => {} });
            const machine = storage.getState().machineListByServerId[homeBScopeId]?.find((candidate) => candidate.id === 'machine-b');
            if (!machine) throw new Error('Missing Home B fixture');
            await selectMountedComposerMachine(picker, homeAToken, machine, homeBScopeId);
            expect(hostWrites).toContainEqual(expect.objectContaining({ machineId: 'machine-b', spawnServerId: homeBScopeId }));
            expect(routeBoundary.params).toEqual({});
        } finally {
            await createHook.unmount();
            routeBoundary.params = { machineId: 'machine-b', directory: '/workspace/project', spawnServerId: homeBScopeId };
        }
    });

    it.each(['settings', 'sessions'] as const)('keeps the scoped picker Home when another Home has the same Machine id and hydrated %s', async (historySource) => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({
            version: 1,
            activeTargetKind: 'group',
            activeTargetId: 'both',
            groups: [{ id: 'both', name: 'Both', serverIds: [homeAScopeId, homeBScopeId] }],
        });
        const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        await updateEffectiveHomeViewState(() => profiles.loadHomeViewState()!, { scope: 'tab' });
        expect(profiles.loadHomeViewState()).toMatchObject({ activeTargetKind: 'group', activeTargetId: 'both', groups: [{ serverIds: [homeAScopeId, homeBScopeId] }] });
        routeBoundary.params = { machineId: 'machine-b', spawnServerId: homeAScopeId };
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createMachineFixture } = await import('@/dev/testkit');
        storage.getState().activateProfileScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applyMachines([createMachineFixture({
            id: 'machine-b',
            metadata: { host: 'home-a-machine', platform: 'linux', homeDir: '/home-a', happyHomeDir: '/home-a/.happy', happyCliVersion: 'test' },
        })], true, { sourceServerId: homeAScopeId });
        const createHook = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeBScopeId });
        try {
            await act(async () => {
                if (historySource === 'settings') {
                    storage.getState().applyAuthoringMemory({
                        recentMachinePaths: [{ machineId: 'machine-b', path: '/home-a/recent' }],
                    });
                } else {
                    const { createSessionFixture } = await import('@/dev/testkit');
                    const session = createSessionFixture({
                        id: 'home-a-session',
                        metadata: { path: '/home-a/session-path', host: 'home-a-machine', machineId: 'machine-b' },
                    });
                    storage.setState({ sessions: { [session.id]: session }, isDataReady: true });
                }
            });
            expect(storage.getState().settingsScope?.serverId).toBe(homeAScopeId);
            if (historySource === 'settings') {
                expect(storage.getState().authoringMemory.recentMachinePaths).toEqual([{ machineId: 'machine-b', path: '/home-a/recent' }]);
            } else {
                expect(storage.getState().profileScope?.serverId).toBe(homeAScopeId);
                expect(storage.getState().sessions['home-a-session']?.metadata?.path).toBe('/home-a/session-path');
            }
            // Focus may change before the new Home's Account settings hydrate.
            await act(async () => { await profiles.setActiveServerId(homeBScopeId); });
            const model = createHook.getCurrent();
            const props = model.variant === 'simple' ? model.simpleProps : model.wizardProps.footer;
            await act(async () => { props.promptStore.setPrompt('Keep this newer draft'); });
            const renderPicker = props.machinePopover?.renderContent;
            if (typeof renderPicker !== 'function') throw new Error('Missing Machine picker renderer');
            const picker = renderPicker({ maxHeight: 560, requestClose: () => {} });
            type PickerProps = React.ComponentProps<typeof import('../components/NewSessionMachineSelectionContent').NewSessionMachineSelectionContent>;
            if (!React.isValidElement<PickerProps>(picker)) throw new Error('Missing Machine picker');
            const { loadEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
            expect(loadEffectiveHomeViewState()).toMatchObject({ activeTargetKind: 'group', activeTargetId: 'both' });
            const { NewSessionMachineSelectionContent } = await import('../components/NewSessionMachineSelectionContent');
            const pickerScreen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>{picker}</InjectedAuthProvider>);
            try {
                const content = () => pickerScreen.root.findByType(NewSessionMachineSelectionContent);
                await vi.waitFor(() => expect(content().props.groups.map((group: { serverId: string }) => group.serverId)).toContain(homeBScopeId));
                const machine = storage.getState().machineListByServerId[homeBScopeId]?.find((candidate) => candidate.id === 'machine-b');
                if (!machine) throw new Error('Missing Home B fixture');
                await act(async () => content().props.onSelectScopedMachine({ ...machine, serverId: homeBScopeId, serverName: 'Home B' }));
            } finally { await pickerScreen.unmount(); }
            await createHook.rerender();
            const selected = createHook.getCurrent();
            expect(selected.variant === 'simple' ? selected.simpleProps.targetServerId : selected.wizardProps.machine.serverId)
                .toBe(homeBScopeId);
            expect(selected.variant === 'simple' ? selected.simpleProps.selectedPath : selected.wizardProps.machine.selectedPath)
                .toBe('~');
            expect(props.promptStore.getPrompt()).toBe('Keep this newer draft');
        } finally {
            await createHook.unmount();
            routeBoundary.params = { machineId: 'machine-b', directory: '/workspace/project', spawnServerId: homeBScopeId };
        }
    });

    it('does not borrow an active-Home Machine when the exact target Home has no snapshot', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await selectHomeView({
            version: 1,
            activeTargetKind: 'server',
            activeTargetId: homeBScopeId,
            groups: [],
        });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createMachineFixture } = await import('@/dev/testkit');
        storage.getState().activateProfileScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applyMachines([createMachineFixture({
            id: 'machine-b',
            metadata: { displayName: 'Wrong Home Machine', host: 'wrong-home-machine', platform: 'linux', homeDir: '/wrong-home', happyHomeDir: '/wrong-home/.happy', happyCliVersion: 'test' },
        })], true, { sourceServerId: homeAScopeId });
        const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        await updateEffectiveHomeViewState(() => profiles.loadHomeViewState()!, { scope: 'tab' });
        storage.setState({ machineListByServerId: {} });
        routeBoundary.params = { machineId: 'machine-b', directory: '/workspace/project', spawnServerId: homeBScopeId };
        const createHook = await renderProductionCreateCaller({ activeServerId: homeAScopeId });
        try {
            const model = createHook.getCurrent();
            expect(model.variant === 'simple' ? model.simpleProps.machineName : model.wizardProps.machine.selectedMachine?.metadata?.displayName)
                .not.toBe('Wrong Home Machine');
            expect(model.variant === 'simple' ? model.simpleProps.targetServerId : model.wizardProps.machine.serverId).toBe(homeBScopeId);
            expect(model.variant === 'simple' ? model.simpleProps.canCreate : model.wizardProps.footer.canCreate).toBe(false);
            expect(model.variant === 'simple' ? model.simpleProps.selectedPath : model.wizardProps.machine.selectedPath)
                .toBe('/workspace/project');
            socketBoundary.emits.mockClear();
            await act(async () => { await readProductionCreateAction(model)({ initialMessage: 'skip' }); });
            expect(socketBoundary.emits).not.toHaveBeenCalled();
        } finally {
            await createHook.unmount();
        }
    });

    it('reopens the Machine picker from Sync inventory without a new HTTP census', async () => {
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        let censusReads = 0;
        sessionHttpBoundary = async (url) => {
            const path = new URL(url).pathname;
            if (path === '/v1/machines') {
                censusReads += 1;
                return null;
            }
            return coreHttp(path);
        };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('picker-census', { applyConnectionManager: true }));
        await primeMachinePoolsFeature([homeAScopeId], false);
        const { createMachineFixture } = await import('@/dev/testkit');
        const now = Date.now();
        const machines = ['machine-a', 'machine-b'].map(id => createMachineFixture({ id, active: true, activeAt: now, updatedAt: now }));
        machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, machines);
        await sync!.refreshMachinesThrottled({ force: true });
        expect(censusReads).toBeGreaterThan(0);
        const settled = censusReads;
        routeBoundary.params = { serverId: homeAScopeId };
        const { useMachinePickerScreenModel } = await import('./machines/useMachinePickerScreenModel');

        for (let open = 0; open < 2; open += 1) {
            const picker = await renderHook(() => useMachinePickerScreenModel());
            try {
                await flushHookEffects();
                const groups: import('../components/NewSessionMachineSelectionContent').NewSessionMachineSelectionContentProps['groups'] =
                    picker.getCurrent().content.props.groups;
                expect(groups.flatMap(group => group.machines.map(machine => machine.id))).toEqual(['machine-a', 'machine-b']);
            } finally {
                await picker.unmount();
            }
        }

        expect(censusReads - settled).toBe(0);
    });

    it('reopens the server-start recipe without describing an unchanged Machine projection', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('recipe-projection', { applyConnectionManager: true }));
        const { createMachineFixture } = await import('@/dev/testkit');
        const now = Date.now();
        const machine = createMachineFixture({ id: 'recipe-machine', active: true, activeAt: now, updatedAt: now });
        machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, [machine]);
        await sync!.refreshMachinesThrottled({ force: true });
        const { useSessionServerStartDraftRecipe } = await import('../useSessionServerStartDraftRecipe');
        const props = { target: { machineId: machine.id, serverId: homeAScopeId }, seed: { directory: '/workspace/project' } };
        const describeCount = () => socketBoundary.emits.mock.calls.filter(([request]) =>
            request.payload?.method?.includes('contributionRegistryProjection.describe')).length;
        const beforeOpen = describeCount();
        const first = await renderHook(() => useSessionServerStartDraftRecipe(props));
        try {
            await vi.waitFor(() => expect(first.getCurrent().agentTargets.length).toBeGreaterThan(0));
            expect(describeCount() - beforeOpen).toBeGreaterThan(0);
        } finally {
            await first.unmount();
        }
        const settled = describeCount();

        const reopened = await renderHook(() => useSessionServerStartDraftRecipe(props));
        try {
            await vi.waitFor(() => expect(reopened.getCurrent().agentTargets.length).toBeGreaterThan(0));
            await flushHookEffects();
            expect(describeCount() - settled).toBe(0);
        } finally {
            await reopened.unmount();
        }
    });

    it('normalizes a rejected route Home without accepting its Machine from another exact Home', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createMachineFixture } = await import('@/dev/testkit');
        storage.getState().activateProfileScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-b' })], true, { sourceServerId: homeAScopeId });
        routeBoundary.params = { selectedId: 'machine-b', spawnServerId: homeBScopeId };
        const { useMachinePickerScreenModel } = await import('./machines/useMachinePickerScreenModel');
        const picker = await renderHook(() => useMachinePickerScreenModel());
        try {
            expect(picker.getCurrent().content.props.selectedServerId).toBe(homeAScopeId);
            expect(picker.getCurrent().content.props.selectedMachine).toBeNull();
        } finally {
            await picker.unmount();
        }
    });

    it.each([
        { otherLabel: 'selectable', otherActiveAt: Date.now() },
        { otherLabel: 'offline', otherActiveAt: 1 },
        { otherLabel: 'available to other drafts only (shared template)', otherActiveAt: Date.now(), template: true },
    ])('does not auto-select one Home Machine while another Home has a rendered $otherLabel Machine', async ({ otherActiveAt, template }) => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA());
        await arrangeHomeB();
        await primeMachinePoolsFeature([homeAScopeId, homeBScopeId], false);
        await selectHomeView({
            version: 1,
            activeTargetKind: 'group',
            activeTargetId: 'both',
            groups: [{ id: 'both', name: 'Both', serverIds: [homeAScopeId, homeBScopeId] }],
        });
        const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        await updateEffectiveHomeViewState(() => profiles.loadHomeViewState()!, { scope: 'tab' });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createMachineFixture } = await import('@/dev/testkit');
        const now = Date.now();
        machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, [createMachineFixture({ id: 'machine-a', activeAt: now, updatedAt: now })]);
        machineHttpSnapshots.set(new URL(homeB.serverUrl).origin, [createMachineFixture({ id: 'machine-b', activeAt: otherActiveAt, updatedAt: otherActiveAt })]);
        storage.getState().activateProfileScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-a', activeAt: now, updatedAt: now })], true, { sourceServerId: homeAScopeId });
        storage.setState({
            machineListByServerId: {
                [homeBScopeId]: [createMachineFixture({ id: 'machine-b', activeAt: otherActiveAt, updatedAt: otherActiveAt })],
            },
            machineListStatusByServerId: { [homeAScopeId]: 'idle', [homeBScopeId]: 'idle' },
        });
        const draftId = crypto.randomUUID();
        routeBoundary.params = { draftId, draftServerId: homeAScopeId, draftAccountId: 'account-a' };
        if (template) {
            const { writeNewSessionDraftToRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            const { applyNewSessionDraftSeedV1 } = await import('@/components/sessions/new/newSessionDraftSeed');
            const { NEW_BOT_SEED } = await import('@/components/sessions/bots/newBotDraft');
            const draft = applyNewSessionDraftSeedV1({ seed: NEW_BOT_SEED, existingDraft: null, updatedAt: Date.now() });
            writeNewSessionDraftToRepository({ scope: { serverId: homeAScopeId, accountId: 'account-a' }, draftId,
                draft: { ...draft, botTemplate: { source: { kind: 'artifact', serverId: homeAScopeId, artifactId: 'shared-template' }, version: '1.0.0' } },
                materializationIntent: 'seededContext' });
        }
        routeBoundary.replace.mockClear();

        const { useMachinePickerScreenModel } = await import('./machines/useMachinePickerScreenModel');
        const picker = await renderHook(() => useMachinePickerScreenModel());
        try {
            await vi.waitFor(() => {
                expect(picker.getCurrent().content.props.groups).toHaveLength(template ? 1 : 2);
                expect(
                    picker.getCurrent().content.props.poolGroups.every((group: { projectionReady: boolean }) => group.projectionReady),
                    JSON.stringify({
                        groups: picker.getCurrent().content.props.groups,
                        poolGroups: picker.getCurrent().content.props.poolGroups,
                    }),
                ).toBe(true);
            });
            if (!template) expect(routeBoundary.replace).not.toHaveBeenCalled();
        } finally {
            await picker.unmount();
        }
    });

    it.each([true, undefined] as const)('shows a Pool fullness notice only when the Home reports overfull=%s', async (overfull) => {
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { createMachinePoolViewFixture, createMachinePoolPrivateViewFixture } = await import('@/dev/testkit/fixtures/machinePoolFixtures');
        const { MachinePoolListOutputV1Schema, MachinePoolResolveResultV1Schema } = await import('@happier-dev/protocol/machines/pools/v1');
        const { NewSessionScreen } = await import('../NewSessionScreen');
        const { AgentInput } = await import('@/components/sessions/agentInput');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const coreHttp = await createDraftSurfaceCoreHttpBoundary();
        const pool = createMachinePoolViewFixture({ memberMachineIds: ['machine-b'] });
        const other = createHydratedPlainMachineFixture({ id: 'other-machine', accountId: 'account-a',
            machine: { activeAt: Date.now() } });
        const draftId = crypto.randomUUID();
        let reportedOverfull = overfull;
        let poolResolutions = 0;
        sessionHttpBoundary = (url, init) => {
            const { origin, pathname: path } = new URL(url);
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, id => {
                    const machine = machineHttpSnapshots.get(origin)?.find(candidate => candidate.id === id);
                    return machine ? createPlainMachineRowFixture({ id, accountId: 'account-a', machine }) : null;
                });
            }
            if (path === '/v1/machines/pools/list') {
                return Response.json(MachinePoolListOutputV1Schema.parse({ pools: [createMachinePoolPrivateViewFixture(pool)] }));
            }
            if (path === '/v1/machines/pools/resolve') {
                poolResolutions += 1;
                return Response.json(MachinePoolResolveResultV1Schema.parse({
                    kind: 'resolved', poolId: pool.pool.id, machineId: 'machine-b', priorityTier: 0,
                    ...(reportedOverfull ? { overfull: reportedOverfull } : {}),
                }));
            }
            return coreHttp(path);
        };
        accountHttpSettings = { useEnhancedSessionWizard: false };
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(`pool-fullness-${overfull}`, { applyConnectionManager: true }));
        await primeMachinePoolsFeature([homeAScopeId], true);
        routeBoundary.params = { draftId, spawnServerId: homeAScopeId, machineId: 'machine-b' };
        const fixture = await renderProductionCreateCaller({ activeServerId: homeAScopeId, targetServerId: homeAScopeId, draftId });
        await fixture.unmount();
        const machines = [...(machineHttpSnapshots.get(new URL(homeA.serverUrl).origin) ?? []), other];
        machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, machines);
        storage.getState().applyMachines(machines, true, { sourceServerId: homeAScopeId });
        socketBoundary.result = { type: 'success', disposition: 'created', sessionId: 'pool-session',
            executionTarget: { serverId: homeAScopeId, machineId: 'machine-b' },
            organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'accepted', localId: 'pool-input' } };
        const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: homeAToken }}>
            <NewSessionScreen presentation="screen" />
        </InjectedAuthProvider>);
        const notice = 'machinePools.resolvedOverfull';
        const statusText = () => screen.findHostByTestId('agent-input-connection-status-text')?.children ?? [];
        const poolRow = `new-session-machine-pool-option:${homeAScopeId}:${pool.pool.id}`;
        const waitForEnabledRow = async (testID: string) => {
            await vi.waitFor(() => {
                const host = screen.findHostByTestId(testID);
                expect(host, testID).not.toBeNull();
                expect(screen.findAllByTestId(testID).some(node => typeof node.props.onPress === 'function' && node.props.disabled === false),
                    host ? screen.getTextContent(host) : testID).toBe(true);
            });
        };
        const choosePool = async (label: string) => {
            await screen.pressByTestIdAsync('agent-input-machine-chip');
            await waitForEnabledRow(poolRow);
            await screen.pressByTestIdAsync(poolRow);
            await vi.waitFor(() => expect(routeBoundary.params.machinePoolId,
                `${label} (Home resolutions: ${poolResolutions})`).toBe(pool.pool.id));
            await vi.waitFor(() => expect(screen.findByTestId(poolRow)).toBeNull());
        };
        try {
            const editor = screen.findAllByTestId('new-session-composer-input').find(node => typeof node.props.onChangeText === 'function');
            if (!editor) throw new Error('Expected the mounted New Session editor');
            await act(async () => editor.props.onChangeText('Start on the resolved machine'));
            const send = () => screen.findHostByTestId('new-session-composer-send');
            await vi.waitFor(() => expect(send()?.props.accessibilityState?.disabled,
                screen.findByType(AgentInput).props.connectionStatus?.text).toBe(false));
            await choosePool('First Pool choice');
            if (overfull) {
                expect(statusText()).toContain(notice);
                await screen.pressByTestIdAsync('agent-input-connection-recovery');
                const otherRow = `new-session-machine-option:${other.id}`;
                await waitForEnabledRow(otherRow);
                await screen.pressByTestIdAsync(otherRow);
                await vi.waitFor(() => expect(routeBoundary.params.machineId).toBe(other.id));
                expect(statusText()).not.toContain(notice);
                await choosePool('Pool choice after a direct machine');
                expect(statusText()).toContain(notice);
                reportedOverfull = undefined;
                await choosePool('Pool is no longer full');
                await vi.waitFor(() => expect(statusText()).not.toContain(notice));
                reportedOverfull = true;
                await choosePool('Pool fills again');
                await vi.waitFor(() => expect(statusText()).toContain(notice));
            } else {
                expect(statusText()).not.toContain(notice);
            }
            await screen.pressByTestIdAsync('new-session-composer-send');
            await vi.waitFor(() => expect(sessionSpawnCalls()).toHaveLength(1));
            expect(sessionSpawnCalls()[0]?.input).toMatchObject({
                executionTarget: { serverId: homeAScopeId, machineId: 'machine-b' },
                initialInput: { text: 'Start on the resolved machine' },
            });
        } finally { await screen.unmount(); }
    });

    it.each([
        { label: 'waits for a cold Pool projection before selecting a Machine', cachedPools: undefined },
        { label: 'retains a hydrated empty Pool projection while refreshing Machine choices', cachedPools: [] },
    ])('$label', async ({ cachedPools }) => {
        // Pools are choices only beside a Machine list this Home could read, so it needs its connection.
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA(cachedPools ? 'cached-pools' : 'cold-pools', { applyConnectionManager: true }));
        const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        await updateEffectiveHomeViewState(() => profiles.loadHomeViewState()!, { scope: 'tab' });
        const { buildServerFeaturesResponse } = await import('@/hooks/server/serverFeaturesTestUtils');
        const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const { resetMachinePoolSyncRuntimeForTests } = await import('@/sync/engine/machines/machinePoolSyncRuntime');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createMachineFixture } = await import('@/dev/testkit');
        const { MachinePoolListOutputV1Schema } = await import('@happier-dev/protocol/machines/pools/v1');
        const features = buildServerFeaturesResponse();
        const featuresWithPools = {
            ...features,
            features: {
                ...features.features,
                machines: { ...features.features.machines, pools: { enabled: true } },
            },
        };
        let releasePoolList!: () => void;
        const poolListGate = new Promise<void>((resolve) => { releasePoolList = resolve; });
        let poolListRequestCount = 0;

        resetMachinePoolSyncRuntimeForTests();
        resetServerFeaturesClientForTests();
        await resetServerReachabilitySupervisors();
        await primeMachinePoolsFeature([homeAScopeId], true);
        sessionHttpBoundary = async (url) => {
            if (url.endsWith('/v1/features')) {
                return Response.json(featuresWithPools);
            }
            if (url.endsWith('/v1/machines/pools/list')) {
                poolListRequestCount += 1;
                await poolListGate;
                return Response.json(MachinePoolListOutputV1Schema.parse({
                    pools: [{
                        pool: {
                            id: '00000000-0000-4000-8000-000000000001',
                            name: { kind: 'available', label: { content: { t: 'plain', v: 'Existing pool' }, recipientEnvelope: null } },
                            description: null,
                            revision: 1,
                            createdAt: 1,
                            updatedAt: 1,
                            members: [],
                        },
                        availability: { state: 'known', connectedCount: 0, enabledCount: 0 },
                    }],
                }));
            }
            return null;
        };
        storage.getState().activateProfileScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().activateSettingsScope({ serverId: homeAScopeId, accountId: 'account-a' });
        storage.getState().applySettings(storage.getState().settings, 1);
        const machines = [createMachineFixture({
            id: 'only-machine',
            activeAt: Date.now(),
            updatedAt: Date.now(),
            metadata: {
                displayName: 'Only Machine',
                host: 'only-machine',
                platform: 'linux',
                happyCliVersion: '0.0.0-test',
                happyHomeDir: '/workspace/.happy',
                homeDir: '/workspace',
            },
        })];
        machineHttpSnapshots.set(new URL(homeA.serverUrl).origin, machines);
        storage.getState().applyMachines(machines, true, { sourceServerId: homeAScopeId });
        storage.setState({
            machinePoolListByServerId: cachedPools === undefined ? {} : { [homeAScopeId]: cachedPools },
            machinePoolListStatusByServerId: { [homeAScopeId]: 'idle' },
            machinePoolAccountIdByServerId: cachedPools === undefined ? {} : { [homeAScopeId]: 'account-a' },
        });
        routeBoundary.params = { draftId: crypto.randomUUID() };
        routeBoundary.replace.mockClear();
        const { invalidateMachinePoolProjection } = await import('@/sync/engine/machines/machinePoolProjection');
        const refresh = invalidateMachinePoolProjection(homeAScopeId);
        await vi.waitFor(() => expect(poolListRequestCount).toBeGreaterThan(0));
        const { useMachinePickerScreenModel } = await import('./machines/useMachinePickerScreenModel');
        const picker = await renderHook(() => useMachinePickerScreenModel());
        try {
            const readProjectionReady = () => picker.getCurrent().content.props.poolGroups[0]?.projectionReady;
            // The Pool refresh is still held: known Pools only wait for the connection's first Machine list.
            if (cachedPools) await vi.waitFor(() => expect(readProjectionReady()).toBe(true));
            else expect(readProjectionReady()).toBe(false);
            const machineIdWhilePending = routeBoundary.params.machineId;
            const replacementsWhilePending = routeBoundary.replace.mock.calls.length;

            await act(async () => {
                releasePoolList();
                await refresh;
            });
            await vi.waitFor(() => {
                expect(picker.getCurrent().content.props.poolGroups[0]?.pools).toHaveLength(1);
            });
            expect(machineIdWhilePending).toBeUndefined();
            expect(replacementsWhilePending).toBe(0);
            expect(routeBoundary.params.machineId).toBeUndefined();
            expect(routeBoundary.replace).not.toHaveBeenCalled();
        } finally {
            await picker.unmount();
        }
    });

    it('keeps Home removal and push cleanup scoped, then fails the retired explicit B target closed', async () => {
        ({ homeA, homeAScopeId, homeAToken } = await arrangeFocusedHomeA('', { applyConnectionManager: true }));
        await waitForReceivedAccountSettings();
        await arrangeHomeB();
        await expect(TokenStorage.setCredentialsForServerUrl(
            homeB.serverUrl,
            { serverId: homeBScopeId },
            { token: homeBToken },
        )).resolves.toBe(true);
        const createHook = await renderProductionCreateCaller({
            activeServerId: homeAScopeId,
            targetServerId: homeBScopeId,
        });
        try {
            const { saveLastRegisteredExpoPushToken } = await import('@/sync/domains/state/pushTokenRegistration');
            saveLastRegisteredExpoPushToken('ExponentPushToken[multi-home]');
            socketBoundary.fetches.mockClear();
            const { removeServerProfileUiAction } = await import('@/components/serverProfiles/removeServerProfileUiAction');
            await act(async () => {
                await expect(removeServerProfileUiAction({
                    profileId: homeB.id,
                    serverUrl: homeB.serverUrl,
                })).resolves.toEqual({ kind: 'completed' });
            });
            await expect(TokenStorage.getCredentialsForServerUrl(homeB.serverUrl, { serverId: homeBScopeId }))
                .resolves.toBeNull();
            await expect(TokenStorage.getCredentialsForServerUrl(homeA.serverUrl, { serverId: homeAScopeId }))
                .resolves.toEqual({ token: homeAToken });
            await vi.waitFor(() => {
                expect(socketBoundary.fetches.mock.calls.some(([url, method]) => method === 'DELETE'
                    && String(url) === `${homeB.serverUrl}/v1/push-tokens/ExponentPushToken%5Bmulti-home%5D`)).toBe(true);
            });
            expect(socketBoundary.fetches.mock.calls.some(([url, method]) => method === 'DELETE'
                && String(url).startsWith(`${homeA.serverUrl}/v1/push-tokens`)),
                JSON.stringify(socketBoundary.fetches.mock.calls))
                .toBe(false);

            expect(profiles.getActiveServerSnapshot().serverId).toBe(homeAScopeId);
            expect(profiles.listServerProfiles().filter((profile) => profile.serverIdentityId === 'srv_home_b')).toHaveLength(0);
            await createHook.rerender();
            const retiredHomeModel = createHook.getCurrent();
            expect(retiredHomeModel.variant === 'simple'
                ? retiredHomeModel.simpleProps.targetServerId
                : retiredHomeModel.wizardProps.machine.serverId).toBe(homeAScopeId);
            socketBoundary.fetches.mockClear();
            socketBoundary.emits.mockClear();
            await act(async () => {
                await readProductionCreateAction(createHook.getCurrent())({ initialMessage: 'skip' });
            });
            expect(socketBoundary.emits).not.toHaveBeenCalled();
            expect(modalBoundary.alert).toHaveBeenCalledWith('common.error', 'newSession.noMachineSelected');
            expect(observabilityBoundary.capture).not.toHaveBeenCalled();
        } finally {
            await createHook.unmount().catch(() => undefined);
        }
    });
});
