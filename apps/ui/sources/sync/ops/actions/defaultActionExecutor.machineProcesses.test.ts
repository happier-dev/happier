import type { DesktopPresentedNotification } from '@/activity/notifications/channels/tauriNotificationPlugin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { resetMmkvStoresForTests } from '@/dev/reactNativeMmkvStub';
import { buildGuardStopWarningPushDataV1 } from '@happier-dev/protocol/activity/webhookPayload';
import { PUSH_NOTIFICATION_ACTION_IDS } from '@happier-dev/protocol/push/pushNotificationActions';
import { ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1, splitPushDataForEncryptionV1 } from '@happier-dev/protocol/push/encryptedPushContentV1';
import * as React from 'react';
import { createDeferred, renderScreen, flushHookEffects } from '@/dev/testkit';

const rpc = vi.hoisted(() => ({ machine: vi.fn() }));
const nativeNotifications = vi.hoisted(() => ({ listener: null as ((response: unknown) => void) | null,
    pendingResponses: [] as unknown[],
    desktop: false,
    received: new Set<() => void>(),
    onDismiss: undefined as (() => void) | undefined,
    presented: [] as (DesktopPresentedNotification | import('expo-notifications').Notification)[], dismissed: [] as string[] }));
vi.mock('@tauri-apps/plugin-notification', () => ({ isPermissionGranted: async () => true,
    requestPermission: async () => 'granted', sendNotification: vi.fn() }));
vi.mock('@/utils/platform/desktopHost', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    isDesktopHost: () => nativeNotifications.desktop,
    desktopHostKind: () => nativeNotifications.desktop ? 'tauri' : null,
    listenDesktopHostEvent: async (_event: string, listener: (response: unknown) => void) => {
        nativeNotifications.listener = listener;
        return () => { nativeNotifications.listener = null; };
    },
    invokeDesktopHost: async (command: string, args?: Record<string, unknown>) => {
        if (command === 'desktop_notification_take_responses') return nativeNotifications.pendingResponses.splice(0);
        if (command === 'desktop_notification_list') return nativeNotifications.presented;
        if (command === 'desktop_notification_remove') {
            nativeNotifications.dismissed.push(String(args?.identifier));
            nativeNotifications.presented = nativeNotifications.presented.filter(notice => notice.request.identifier !== args?.identifier);
            return;
        }
        throw new Error(`Unexpected native notification command ${command}`);
    },
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'ios' } }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Only the OS notification delivery is replaced; parsing, routing and Action admission stay real.
vi.mock('@/utils/platform/loadExpoNotifications', () => ({ loadExpoNotifications: async () => ({
    DEFAULT_ACTION_IDENTIFIER: 'default', getLastNotificationResponseAsync: async () => null,
    getPresentedNotificationsAsync: async () => nativeNotifications.presented,
    dismissNotificationAsync: async (id: string) => { nativeNotifications.dismissed.push(id);
        nativeNotifications.presented = nativeNotifications.presented.filter(notice => notice.request.identifier !== id);
        nativeNotifications.onDismiss?.(); },
    addNotificationReceivedListener: (listener: () => void) => {
        nativeNotifications.received.add(listener);
        return { remove: () => { nativeNotifications.received.delete(listener); } };
    },
    addNotificationResponseReceivedListener: (listener: (response: unknown) => void) => {
        nativeNotifications.listener = listener;
        return { remove: () => { if (nativeNotifications.listener === listener) nativeNotifications.listener = null; } };
    },
}) }));
// These transport cases start after the present user accepts the shared confirmation.
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
// Only daemon network transport is replaced; Account capture, schemas and approval remain real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(rpc.machine);
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes); installDisconnectedServerSocketBoundary();
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { parseNotificationTap } = await import('@/activity/notifications/notificationRouting');
const { createMachineGuardViewFixture } = await import('@/sync/domains/machines/guard/guardViewFixtures');
const { executeMachineProcessesActionV1, executeMachineProcessesLeftBehindCleanUpV1, executeMachineProcessesStartAgainV1 } = await import('@/sync/domains/machines/processes/machineProcessesActions');
const { createFrontDoorRuntimeActionExecutor } = await import('./frontDoorRuntimeActionExecutor');
const { keepMachineGuardWorkRunningViaAction, undoMachineGuardActivityViaAction } = await import('@/sync/domains/machines/guard/machineGuardRpc');
const { fetchMachineVitalsViaMachineRpc, fetchMachineVitalsHistoryViaMachineRpc, watchMachineVitalsViaMachineRpc } = await import('@/sync/domains/machines/resources/machineRpc');
const { fetchMachineProcessesViaMachineRpc, watchMachineProcessesViaMachineRpc } = await import('@/sync/domains/machines/processes/machineProcessesRpc');
const { DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes');
const { executeGuardStopWarningAction, reconcileGuardStopWarningNotifications } = await import('@/activity/notifications/guardStopWarningLifecycle');
const { machineGuardStore, machineGuardWarningStore } = await import('@/sync/domains/machines/guard/machineGuardStore');
const { storage } = await import('@/sync/domains/state/storage');
const { captureLazyActionAccountContext } = await import('./actionAccountContext');
const { resolveAuthCredentialsScopeKey } = await import('@/auth/storage/resolveAuthCredentialsScopeKey');
const { getLocalServiceLauncherState, resetLocalServiceLauncherStoreForTests, subscribeLocalServiceLauncherStore } = await import('@/sync/domains/local/services/launch/sharedStore');
const initialStorage = storage.getState();
let serverId: string;
let savedHomeId: string;
beforeEach(async () => {
    await homes.reset();
    // The warmed reader case publishes and persists a real Settings baseline.
    // Retire that fixture state together, so the next Home reads its own policy.
    resetMmkvStoresForTests();
    storage.setState(initialStorage, true);
    await loadSyncSingletonForTests(); rpc.machine.mockReset();
    machineGuardStore.reset(); machineGuardWarningStore.reset(); nativeNotifications.presented = []; nativeNotifications.dismissed = []; nativeNotifications.onDismiss = undefined;
    nativeNotifications.desktop = false;
    nativeNotifications.pendingResponses = [];
    savedHomeId = await homes.addHome({ name: 'Process Home', serverUrl: 'https://process-actions.test', serverIdentityId: 'srv_process_actions', accountId: 'owner', currentAccount: true });
    // Harness mutations use their saved registration handle; Actions retain the advertised Home scope.
    serverId = 'srv_process_actions';
});
afterEach(async () => {
    vi.useRealTimers();
    resetLocalServiceLauncherStoreForTests();
    await homes.reset();
    storage.setState(initialStorage, true);
    resetMmkvStoresForTests();
    machineGuardStore.reset(); machineGuardWarningStore.reset();
});
const kill = { machineId: 'm', tree: true, targets: [{ ref: 'r', expect: { level: 'proven' as const, owner: { kind: 'session' as const, sessionId: 's' } } }] };
describe('machine process Actions through the captured UI Home', () => {
    it('binds an explicitly selected one-Session Directly choice to the private reviewed host invocation', async () => {
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { SessionCreationKeyV1Schema } = await import('@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1');
        const { executeSessionSpawnNewAction } = await import('./sessionSpawnNewAction');
        const { computeActionInputApprovalDigestV1 } = await import('@happier-dev/protocol/actions/decisionAuthority');
        const { projectSessionSpawnNewActionResultV1 } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1');
        const machineId = 'override-machine';
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createMachineFixture({ id: machineId, isShared: false })]);
        const input = { creationKey: SessionCreationKeyV1Schema.parse('one-session-directly'),
            executionTarget: { serverId, machineId }, directory: { kind: 'managed' as const },
            agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            isolationOverride: 'directly' as const };
        const created = { type: 'success', disposition: 'created', sessionId: 'direct-session',
            executionTarget: input.executionTarget, organizationPlacement: { folderId: null, tagIds: [] },
            initialInput: { status: 'notRequested' } } satisfies Parameters<typeof projectSessionSpawnNewActionResultV1>[0];
        rpc.machine.mockResolvedValue(created);
        const reviewed: unknown[] = [];
        const executed: unknown[] = [];
        await answerExternalActionAccountForHome(homes, savedHomeId, { actionId: 'session.spawn_new',
            machineId, installationId: 'installation', tokenEpoch: 0, execute: (value, context) => {
                reviewed.push(context.invocation.presentUserConfirmation);
                executed.push(value);
                expect(value).toMatchObject({ isolationOverride: 'directly' });
                return projectSessionSpawnNewActionResultV1(created);
            } });
        expect(await executeSessionSpawnNewAction(input, { surface: 'ui', serverId, expectedAccountId: 'owner',
            actionRequestId: 'direct-confirmation' })).toMatchObject({ ok: true, result: { sessionId: 'direct-session' } });
        expect(reviewed).toEqual([expect.objectContaining({ actionId: 'session.spawn_new',
            // The review covers exactly the start this Machine ran.
            inputDigest: computeActionInputApprovalDigestV1('session.spawn_new', executed[0]), accountId: 'owner' })]);
        expect(rpc.machine).not.toHaveBeenCalled();
    });
    it('reads an offline Machine sandbox policy from opened metadata and refuses malformed policy', async () => {
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const policy = { configuredSandboxes: { local: { provisioner: { pluginId: 'third.party.compute', localId: 'local' }, presetId: 'preset' } },
            workKinds: { sessions: { kind: 'sandbox', configuredSandboxId: 'local', lifecycle: 'fresh' },
                botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } }, agentNativeSandboxEnabled: false } satisfies NonNullable<ReturnType<typeof createMachineFixture>['metadata']>['isolationPolicyV1'];
        const machine = createMachineFixture({ id: 'isolation-machine', metadataVersion: 3, active: false,
            metadata: { ...createMachineFixture().metadata!, isolationPolicyV1: policy } });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
        const executor = createDefaultActionExecutor();
        expect(await executor.execute('machines.isolation.get', { serverId, machineId: machine.id }, {
            surface: 'ui', serverId, expectedAccountId: 'owner',
        })).toEqual({ ok: true, result: { status: 'ready', source: 'stored', policy, metadataVersion: 3 } });
        expect(rpc.machine).not.toHaveBeenCalled();
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [{ ...machine,
            // @ts-expect-error Exercise malformed metadata received from the Machine boundary.
            metadata: { ...machine.metadata!, isolationPolicyV1: { malformed: true } } }]);
        expect(await executor.execute('machines.isolation.get', { serverId, machineId: machine.id }, {
            surface: 'ui', serverId, expectedAccountId: 'owner',
        })).toMatchObject({ ok: true, result: { status: 'invalid' } });
        expect(rpc.machine).not.toHaveBeenCalled();
    });
    it('offers the Machine marker inventory to agents through the same scoped Action used by the UI', async () => {
        rpc.machine.mockResolvedValue({ runs: [] });
        const executor = createDefaultActionExecutor();
        for (const surface of ['ui', 'agent'] as const) {
            expect(await executor.execute('machines.runs.list', { serverId, machineId: 'marker-machine' }, {
                surface, serverId, expectedAccountId: 'owner',
            })).toEqual({ ok: true, result: { runs: [] } });
        }
        const { machineExecutionRunsList } = await import('@/sync/ops/machineExecutionRuns');
        expect(await machineExecutionRunsList('marker-machine', { serverId, accountId: 'owner' }))
            .toEqual({ ok: true, runs: [] });
        expect(rpc.machine.mock.calls.map(([request]) => ({ method: request.method,
            serverId: request.serverId, accountId: request.accountId, machineId: request.machineId }))).toEqual([
            { method: RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST, serverId, accountId: 'owner', machineId: 'marker-machine' },
            { method: RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST, serverId, accountId: 'owner', machineId: 'marker-machine' },
            { method: RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST, serverId, accountId: 'owner', machineId: 'marker-machine' },
        ]);
        expect(homes.artifacts(savedHomeId).list()).toHaveLength(0);
    });

    it('settles the Machine marker inventory when its UI request owner cancels', async () => {
        const entered = createDeferred<void>();
        rpc.machine.mockImplementation(({ signal }: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
            entered.resolve();
            const aborted = () => reject(Object.assign(new Error('aborted'), { code: 'MACHINE_RPC_ABORTED' }));
            if (signal?.aborted) aborted();
            else signal?.addEventListener('abort', aborted, { once: true });
        }));
        const { machineExecutionRunsList } = await import('@/sync/ops/machineExecutionRuns');
        const controller = new AbortController();
        const result = machineExecutionRunsList('marker-machine', { serverId, accountId: 'owner', signal: controller.signal });
        await entered.promise;
        controller.abort();
        expect(await result).toMatchObject({ ok: false });
    });

    it('retains the Machine marker inventory Home when another Account is focused', async () => {
        await homes.addHome({ name: 'Unrelated Home', serverUrl: 'https://unrelated-markers.test',
            accountId: 'unrelated-owner', currentAccount: true });
        rpc.machine.mockResolvedValue({ runs: [] });
        const { machineExecutionRunsList } = await import('@/sync/ops/machineExecutionRuns');
        expect(await machineExecutionRunsList('marker-machine', { serverId, accountId: 'owner' }))
            .toEqual({ ok: true, runs: [] });
        expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId, accountId: 'owner', machineId: 'marker-machine' }));
    });

    it('routes direct native service control through the real UI front door and captured Account', async () => {
        await homes.addHome({ name: 'Unrelated Home', serverUrl: 'https://unrelated-control.test',
            accountId: 'unrelated-owner', currentAccount: true });
        const input = { serverId, machineId: 'service-machine', serviceId: 'instance/web',
            expectedGeneration: 'native-generation', operation: 'restart' };
        const observed = { kind: 'observed', serviceId: input.serviceId, generation: input.expectedGeneration,
            state: 'running', operation: { operationId: 'native-control' } };
        const controlled: unknown[] = [];
        await answerExternalActionAccountForHome(homes, savedHomeId, { actionId: 'machines.services.control',
            machineId: input.machineId, installationId: 'native-installation', tokenEpoch: 0,
            execute: value => { controlled.push(value); return observed; } });
        const confirmation = vi.fn(async () => true);
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: confirmation });
        expect(await executor.execute('machines.services.control', input, {
            surface: 'ui', serverId, expectedAccountId: 'owner',
        })).toEqual({ ok: true, result: observed });
        expect(controlled).toEqual([input]);
        expect(homes.requestsFor('/v1/actions/machines.services.control')).toHaveLength(1);
        expect(rpc.machine).not.toHaveBeenCalled();
        expect(confirmation).not.toHaveBeenCalled();
        expect(homes.artifacts(savedHomeId).list()).toHaveLength(0);
        expect(await executor.execute('machines.services.control', {
            ...input, scope: { kind: 'machine', machineId: input.machineId },
        }, { surface: 'ui', serverId, expectedAccountId: 'owner' })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(controlled).toHaveLength(1);
    });

    it('refreshes its qualified launcher and restores a retired watch after native service control', async () => {
        const account = await captureLazyActionAccountContext(serverId);
        const key = { serverId, accountId: account.accountId, credentialKey: resolveAuthCredentialsScopeKey(account.credentials),
            machineId: 'service-machine', scope: 'workspace' as const, workspaceRoot: '/repo' };
        let running = true;
        let watches = 0;
        await answerExternalActionAccountForHome(homes, savedHomeId, { actionId: 'machines.services.control',
            machineId: key.machineId, installationId: 'native-installation', tokenEpoch: 0,
            execute: () => { running = false; return { kind: 'observed', serviceId: 'instance/web', generation: 'native-generation',
                state: 'stopped', operation: { operationId: 'native-stop' } }; } });
        rpc.machine.mockImplementation(async ({ method }: { method: string }) => {
            if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
                if (++watches === 1) return { ok: false };
                return new Promise(() => {});
            }
            return { protocolVersion: 1, snapshot: { v: 1, machineId: key.machineId, updatedAt: running ? 1_000 : 2_000,
                targets: running ? [{ id: 'instance/web', machineId: key.machineId, source: 'managed_service',
                    sourceClass: { kind: 'managed_service', managedServiceId: 'instance/web' },
                    title: 'Web', confidence: 'high', state: 'available', serviceState: 'running', actions: ['manage'] }] : [] } };
        });
        const release = subscribeLocalServiceLauncherStore(key, () => {});
        try {
            await vi.waitFor(() => expect(getLocalServiceLauncherState(key).targetsById.size).toBe(1));
            expect(watches).toBe(1);
            expect(await createDefaultActionExecutor().execute('machines.services.control', {
                serverId, machineId: key.machineId, serviceId: 'instance/web', expectedGeneration: 'native-generation', operation: 'stop',
            }, { surface: 'ui', serverId, expectedAccountId: 'owner' })).toEqual({ ok: true, result: {
                kind: 'observed', serviceId: 'instance/web', generation: 'native-generation', state: 'stopped',
                operation: { operationId: 'native-stop' },
            } });
            await vi.waitFor(() => expect(getLocalServiceLauncherState(key).targetsById.size).toBe(0));
            expect(watches).toBe(2);
        } finally { release(); account.dispose(); }
    });

    it('routes safe service reads and watch intent through the captured Home without an approval artifact', async () => {
        await homes.addHome({ name: 'Unrelated Home', serverUrl: 'https://unrelated-services.test',
            accountId: 'unrelated-owner', currentAccount: true });
        const machine = { serverId, machineId: 'service-machine' };
        const received: unknown[] = [];
        const requests = [
            ['machines.services.list', machine],
            ['machines.services.discovery', machine],
            ['machines.services.detail', { ...machine, serviceId: 'service', expectedGeneration: 'generation' }],
            ['machines.services.watch', { ...machine, candidateId: 'candidate', expectedRevision: 'native', lifecyclePurpose: 'development' }],
            ['machines.services.unwatch', { ...machine, watchId: 'watch', expectedRevision: 'watches' }],
        ] as const;
        for (const [actionId, input] of requests) {
            await answerExternalActionAccountForHome(homes, savedHomeId, { actionId,
                machineId: machine.machineId, installationId: 'service-installation', tokenEpoch: 0,
                requesterInvocation: 'optional', execute: (value, context) => {
                    received.push({ actionId, input: value, target: context.target });
                    return { kind: 'unavailable', reason: 'denied' };
                } });
            expect(await createDefaultActionExecutor().execute(actionId, input, {
                expectedAccountId: 'owner', surface: 'ui', serverId,
            })).toEqual({ ok: true, result: { kind: 'unavailable', reason: 'denied' } });
        }
        expect(received).toEqual(requests.map(([actionId, input]) => ({ actionId, input,
            target: { kind: 'machine', machineId: machine.machineId } })));
        expect(rpc.machine).not.toHaveBeenCalled();
        expect(homes.artifacts(savedHomeId).list()).toHaveLength(0);
    });

    it('recovers a desktop native launch through Guard admission and withdraws its resolved OS occurrence', async () => {
        nativeNotifications.desktop = true;
        let stopAt: number | undefined = 300_000;
        rpc.machine.mockImplementation(async ({ method }: { method: string }) => {
            if (method === RPC_METHODS.MACHINES_GUARD_GET) return createMachineGuardViewFixture({ idle: stopAt === undefined ? [] : [{
                sessionRef: 's', title: 'Session', agentId: 'codex', status: 'stops_at', stopAt, idleMs: 0,
            }] });
            if (method === RPC_METHODS.MACHINES_GUARD_IDLE_STOP_KEEP_RUNNING) { stopAt = undefined; return { status: 'kept' }; }
            throw new Error(`Unexpected Guard operation ${method}`);
        });
        const data = { ...buildGuardStopWarningPushDataV1({ topic: 'guard_stop_warning', machineId: 'm',
            sessionId: 's', rule: 'idle_sessions', stopAt: 300_000 }), serverUrl: 'https://process-actions.test' };
        const notice = { date: 1, request: { identifier: 'desktop-occurrence', trigger: null,
            content: { title: null, subtitle: null, body: null, data, sound: null, categoryIdentifier: null, accountId: 'owner' } } };
        nativeNotifications.presented = [notice];
        nativeNotifications.pendingResponses = [{ actionIdentifier: PUSH_NOTIFICATION_ACTION_IDS.guardKeepRunningV1, notification: notice }];
        const { useNotificationResponseRouting } = await import('@/activity/notifications/runtime/useNotificationResponseRouting');
        function Probe() { useNotificationResponseRouting({ enabled: true, refreshAuth: async () => {} }); return null; }
        const screen = await renderScreen(React.createElement(Probe));
        await flushHookEffects();
        expect(nativeNotifications.listener).not.toBeNull();
        await vi.waitFor(() => expect(nativeNotifications.dismissed).toEqual(['desktop-occurrence']));
        expect(rpc.machine.mock.calls.map(call => call[0].method)).toEqual([
            RPC_METHODS.MACHINES_GUARD_GET, RPC_METHODS.MACHINES_GUARD_IDLE_STOP_KEEP_RUNNING, RPC_METHODS.MACHINES_GUARD_GET,
        ]);
        rpc.machine.mockClear();
        stopAt = 400_000;
        const stale = { ...notice, request: { ...notice.request, identifier: 'desktop-superseded' } };
        nativeNotifications.presented = [stale];
        nativeNotifications.pendingResponses.push({ actionIdentifier: PUSH_NOTIFICATION_ACTION_IDS.guardKeepRunningV1, notification: stale });
        nativeNotifications.listener?.(undefined);
        await vi.waitFor(() => expect(nativeNotifications.dismissed).toEqual(['desktop-occurrence', 'desktop-superseded']));
        expect(rpc.machine.mock.calls.map(call => call[0].method)).toEqual([
            RPC_METHODS.MACHINES_GUARD_GET, RPC_METHODS.MACHINES_GUARD_GET,
        ]);
        await screen.unmount();
        expect(nativeNotifications.listener).toBeNull();
    });

    it('refuses a recovered desktop warning after the saved Home is rebound to a different Account', async () => {
        nativeNotifications.desktop = true;
        const data = { ...buildGuardStopWarningPushDataV1({ topic: 'guard_stop_warning', machineId: 'm',
            sessionId: 's', rule: 'idle_sessions', stopAt: 300_000 }), serverUrl: 'https://process-actions.test' };
        const notice = { date: 1, request: { identifier: 'old-account-occurrence', trigger: null,
            content: { title: null, subtitle: null, body: null, data, sound: null, categoryIdentifier: null, accountId: 'owner' } } };
        nativeNotifications.presented = [notice];
        nativeNotifications.pendingResponses = [{ actionIdentifier: PUSH_NOTIFICATION_ACTION_IDS.guardKeepRunningV1, notification: notice }];
        await homes.switchAccount(savedHomeId, 'replacement');
        const { useNotificationResponseRouting } = await import('@/activity/notifications/runtime/useNotificationResponseRouting');
        function Probe() { useNotificationResponseRouting({ enabled: true, refreshAuth: async () => {} }); return null; }
        const screen = await renderScreen(React.createElement(Probe));
        await flushHookEffects({ cycles: 20 });
        await screen.unmount();
        expect(nativeNotifications.pendingResponses).toEqual([]);
        expect(rpc.machine).not.toHaveBeenCalled();
        expect(nativeNotifications.dismissed).toEqual([]);
    });
    it('retains a newly delivered warning when the pending-warning snapshot still has stale absence', async () => {
        const watching = createDeferred<void>();
        const freshRead = createDeferred<void>();
        const withdrawn = createDeferred<void>();
        nativeNotifications.onDismiss = () => { withdrawn.resolve(); };
        const parked = createDeferred<unknown>();
        let revision = 1;
        let current: unknown[] = [];
        rpc.machine.mockImplementation(async ({ method, payload }: { method: string; payload: Record<string, unknown> }) => {
            if (method === RPC_METHODS.DAEMON_GUARD_WARNINGS_WATCH) {
                if (payload.cursor === undefined) {
                    if (revision > 1) freshRead.resolve();
                    return { changed: true, cursor: String(revision).repeat(43), warnings: current };
                }
                watching.resolve();
                return parked.promise;
            }
            throw new Error(`Unexpected Guard operation ${method}`);
        });
        const { resolveNotificationSavedHome } = await import('@/activity/notifications/resolveNotificationSavedHome');
        const home = resolveNotificationSavedHome({ serverId: undefined, serverUrl: 'https://process-actions.test' });
        expect(home).not.toBeNull();
        const { resolveMachineDaemonReadServerId } = await import('@/sync/domains/machines/useMachineDaemonReadTarget');
        const key = { serverId: resolveMachineDaemonReadServerId(home!.id), expectedAccountId: 'owner', machineId: 'm' };
        const release = machineGuardWarningStore.subscribe(key, () => {});
        await watching.promise;
        expect(machineGuardWarningStore.getState(key)).toMatchObject({ status: 'ready', pending: false, warnings: [] });
        const { ActivityLocalNotificationRuntime } = await import('@/activity/notifications/runtime/ActivityLocalNotificationRuntime');
        const screen = await renderScreen(React.createElement(ActivityLocalNotificationRuntime));
        try {
            await flushHookEffects({ cycles: 20 });
            expect(nativeNotifications.received.size).toBeGreaterThan(0);
            revision = 2;
            current = [{ rule: 'idle_terminals', terminalId: 'terminal', terminalKey: 'key', label: 'Shell', stopAt: 300_000 }];
            const data = { ...buildGuardStopWarningPushDataV1({ topic: 'guard_stop_warning', machineId: 'm', terminalId: 'terminal',
                terminalKey: 'key', rule: 'idle_terminals', stopAt: 300_000 }), serverUrl: 'https://process-actions.test' };
            nativeNotifications.presented = [{ date: 1, request: { identifier: 'new-terminal-os-id', trigger: null,
                content: { title: null, subtitle: null, body: null, data, sound: null, categoryIdentifier: null,
                    launchImageName: null, badge: null, attachments: [], threadIdentifier: null } } }];
            for (const listener of nativeNotifications.received) listener();
            // Await the actual boundary outcome, not a guessed number of async Account-admission turns.
            await Promise.race([freshRead.promise, withdrawn.promise]);
            await flushHookEffects({ cycles: 20 });
            expect(nativeNotifications.dismissed).toEqual([]);
            await vi.waitFor(() => {
                expect(machineGuardWarningStore.getState(key)).toMatchObject({ pending: false, warnings: current });
            });
        } finally { await screen.unmount(); release(); }
    });
    it('withdraws a delivered terminal warning when another device clears it while the app stays active', async () => {
        const data = { ...buildGuardStopWarningPushDataV1({ topic: 'guard_stop_warning', machineId: 'm', terminalId: 'terminal',
            terminalKey: 'key', rule: 'idle_terminals', stopAt: 300_000 }), serverUrl: 'https://process-actions.test' };
        nativeNotifications.presented = [{ date: 1, request: { identifier: 'terminal-os-id', trigger: null,
            content: { title: null, subtitle: null, body: null, data, sound: null, categoryIdentifier: null,
                launchImageName: null, badge: null, attachments: [], threadIdentifier: null } } }];
        const read = createDeferred<void>();
        const change = createDeferred<unknown>();
        const withdrawn = createDeferred<void>();
        nativeNotifications.onDismiss = () => { withdrawn.resolve(); };
        const parked = createDeferred<unknown>();
        let watched = false;
        const current = [{ rule: 'idle_terminals', terminalId: 'terminal', terminalKey: 'key', label: 'Shell', stopAt: 300_000 }];
        rpc.machine.mockImplementation(async ({ method, payload }: { method: string; payload: Record<string, unknown> }) => {
            if (method === RPC_METHODS.DAEMON_GUARD_WARNINGS_WATCH) {
                if (payload.cursor === undefined) return { changed: true, cursor: 'a'.repeat(43), warnings: current };
                if (watched) return parked.promise;
                watched = true;
                read.resolve();
                return change.promise;
            }
            throw new Error(`Unexpected Guard operation ${method}`);
        });
        const { ActivityLocalNotificationRuntime } = await import('@/activity/notifications/runtime/ActivityLocalNotificationRuntime');
        const screen = await renderScreen(React.createElement(ActivityLocalNotificationRuntime));
        try {
            await read.promise; await flushHookEffects();
            expect(new Set(rpc.machine.mock.calls.map(call => call[0].method))).toEqual(new Set([RPC_METHODS.DAEMON_GUARD_WARNINGS_WATCH]));
            change.resolve({ changed: true, cursor: 'b'.repeat(43), warnings: [] });
            await withdrawn.promise;
            expect(nativeNotifications.dismissed).toEqual(['terminal-os-id']);
        } finally { await screen.unmount(); }
    });
    it('dispatches a real Guard push through the notification parser and canonical Action executor', async () => {
        let stopAt: number | undefined = 300_000;
        const dispatched = createDeferred<void>();
        rpc.machine.mockImplementation(async ({ method }: { method: string }) => {
            if (method === RPC_METHODS.MACHINES_GUARD_GET) return createMachineGuardViewFixture({ idle: stopAt === undefined ? [] : [{ sessionRef: 's', title: 'Session', agentId: 'codex',
                status: 'stops_at', stopAt, idleMs: 0 }] });
            dispatched.resolve(); return { status: 'kept' };
        });
        const data = { ...buildGuardStopWarningPushDataV1({ topic: 'guard_stop_warning', machineId: 'm',
            sessionId: 's', rule: 'idle_sessions', stopAt: 300_000 }), serverUrl: 'https://process-actions.test', accountId: 'owner' };
        const response = {
            actionIdentifier: PUSH_NOTIFICATION_ACTION_IDS.guardKeepRunningV1,
            notification: { request: { identifier: data.notificationId, content: { data } } },
        };
        const parsed = parseNotificationTap({ defaultActionIdentifier: 'default', response });
        expect(parsed?.command.kind).toBe('executeAction');
        if (parsed?.command.kind !== 'executeAction') return;
        const command = parsed.command;
        const foreign = parseNotificationTap({ defaultActionIdentifier: 'default', response: {
            ...response, notification: { request: { identifier: data.notificationId, content: { data: { ...data, accountId: 'other' } } } },
        } });
        expect(foreign?.command.kind).toBe('executeAction');
        if (foreign?.command.kind !== 'executeAction') return;
        expect(await executeGuardStopWarningAction(foreign.command)).toBeNull();
        expect(rpc.machine).not.toHaveBeenCalled();
        const { useNotificationResponseRouting } = await import('@/activity/notifications/runtime/useNotificationResponseRouting');
        function Probe() { useNotificationResponseRouting({ enabled: true, refreshAuth: async () => {} }); return null; }
        const screen = await renderScreen(React.createElement(Probe));
        await flushHookEffects();
        expect(nativeNotifications.listener).not.toBeNull();
        nativeNotifications.listener?.(response);
        await dispatched.promise;
        await flushHookEffects();
        await screen.unmount();
        expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId,
            accountId: 'owner', machineId: 'm', payload: expect.objectContaining({ sessionId: 's' }) }));
        rpc.machine.mockClear(); stopAt = 400_000;
        expect(await executeGuardStopWarningAction(command)).toBeNull();
        expect(rpc.machine.mock.calls.map(call => call[0].method)).toEqual([RPC_METHODS.MACHINES_GUARD_GET]);
        const dismissNotificationAsync = vi.fn(async () => {});
        // A protected push arrives with only its readable fields, the recipient binding and the sealed field.
        const protectedData = { ...splitPushDataForEncryptionV1({ ...data, homeServerIdentityId: 'home-identity', registrationId: 'registration' }).clear,
            [ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1]: { v: 1, key: 'account_notice', envelope: 'sealed', payload: 'sealed' } };
        const delivered = (identifier: string, payload: unknown) => ({ date: 1, request: { identifier, trigger: null,
            content: { title: null, subtitle: null, body: null, data: payload, sound: null, categoryIdentifier: null } } });
        const notifications = { dismissNotificationAsync, getPresentedNotificationsAsync: async () =>
            [delivered('os-delivered-id', data), delivered('os-protected-id', protectedData),
                delivered('os-other-account-id', { ...data, accountId: 'other' })] };
        // Replacing a deadline withdraws only the superseded delivered occurrence.
        await reconcileGuardStopWarningNotifications({ notifications });
        expect(dismissNotificationAsync.mock.calls).toEqual([['os-delivered-id'], ['os-protected-id']]);
        dismissNotificationAsync.mockClear(); stopAt = 300_000;
        await reconcileGuardStopWarningNotifications({ notifications });
        expect(dismissNotificationAsync).not.toHaveBeenCalled();
        stopAt = undefined;
        await reconcileGuardStopWarningNotifications({ notifications });
        expect(dismissNotificationAsync.mock.calls).toEqual([['os-delivered-id'], ['os-protected-id']]);
    });
    it.each(['machines.processes.stop', 'machines.processes.kill', 'machines.processes.leftBehind.cleanUp'] as const)
    ('preserves the delayed %s receipt after cancellation and Account retirement', async actionId => {
        const controller = new AbortController();
        const input = actionId === 'machines.processes.leftBehind.cleanUp' ? { machineId: 'm', refs: ['r'] } :
            actionId === 'machines.processes.kill' ? kill : { machineId: 'm', targets: kill.targets };
        const receipt = actionId === 'machines.processes.leftBehind.cleanUp'
            ? { ended: [{ ref: 'r', freedBytes: 40 }], skipped: [] }
            : { status: 'ended', outcomes: [{ ref: 'r', outcome: 'ended', freedBytes: 40 }] };
        let entered!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        rpc.machine.mockImplementationOnce((request: { operationTimeoutMs?: null }) => {
            entered();
            return new Promise((resolve, reject) => {
                const deadline = request.operationTimeoutMs === null ? null : setTimeout(() => reject(new Error('MACHINE_RPC_TIMEOUT')), DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS);
                setTimeout(() => { if (deadline) clearTimeout(deadline); resolve(receipt); }, DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS + 1000);
            });
        });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const pending = executeMachineProcessesActionV1(actionId, input, { serverId, expectedAccountId: 'owner', signal: controller.signal });
        await started;
        controller.abort();
        await homes.switchAccount(savedHomeId, 'replacement');
        await vi.advanceTimersByTimeAsync(DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS + 1000);
        expect(await pending).toEqual({ ok: true, result: receipt });
    });
    it.each(['keep', 'undo'] as const)('preserves delayed Guard %s through the real Action and UI result adapter', async kind => {
        const controller = new AbortController();
        const receipt = kind === 'keep' ? { status: 'kept' } : { outcomes: [{ entryId: 'e', status: 'restored', path: '/restored' }] };
        let entered!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        rpc.machine.mockImplementationOnce((request: { operationTimeoutMs?: null }) => {
            entered();
            return new Promise((resolve, reject) => {
                const deadline = request.operationTimeoutMs === null ? null : setTimeout(() => reject(new Error('MACHINE_RPC_TIMEOUT')), DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS);
                setTimeout(() => { if (deadline) clearTimeout(deadline); resolve(receipt); }, DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS + 1000);
            });
        });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const key = { serverId, expectedAccountId: 'owner', machineId: 'm', signal: controller.signal };
        const pending = kind === 'keep' ? keepMachineGuardWorkRunningViaAction({ ...key, sessionId: 's' })
            : undoMachineGuardActivityViaAction({ ...key, entryId: 'e' });
        await started;
        controller.abort();
        await homes.switchAccount(savedHomeId, 'replacement');
        await vi.advanceTimersByTimeAsync(DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS + 1000);
        expect(await pending).toEqual({ ok: true, value: receipt });
    });
    it('withholds retired Process reads and refuses effects before dispatch when already cancelled', async () => {
        const controller = new AbortController();
        rpc.machine.mockImplementationOnce(async () => { controller.abort(); return { row: null }; });
        const executor = createDefaultActionExecutor();
        await expect(executor.execute('machines.processes.get', { machineId: 'm', ref: 'r' }, { surface: 'ui', serverId, signal: controller.signal }))
            .rejects.toMatchObject({ name: 'AbortError' });
        rpc.machine.mockClear();
        await expect(executor.execute('machines.processes.kill', kill, { surface: 'ui', serverId, signal: controller.signal }))
            .rejects.toMatchObject({ name: 'AbortError' });
        expect(rpc.machine).not.toHaveBeenCalled();
    });
    it('enforces disabled resource read Actions on domain Retry while keeping parked watch demand on its transport', async () => {
        homes.answer(savedHomeId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: { 'machines.vitals.get': { enabled: false },
                'machines.vitals.history.get': { enabled: false }, 'machines.processes.list': { enabled: false } } },
        } }, version: 1 } });
        const vitals = { machineId: 'm', serverId, view: 'overview' as const };
        // The person's own switch is the named cause.
        const disabled = { ok: false, reason: 'request_failed', errorCode: 'action_disabled',
            failureCause: expect.objectContaining({ errorCode: 'action_disabled', nativeErrorReason: 'disabled_by_settings' }) };
        const processes = { machineId: 'm', serverId, accountId: 'owner', scope: 'all' as const, view: 'tree' as const };
        rpc.machine.mockResolvedValue({ state: 'unavailable', series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, sample: null });
        expect(await fetchMachineVitalsViaMachineRpc(vitals)).toEqual(disabled);
        expect(await fetchMachineVitalsHistoryViaMachineRpc({ ...vitals, range: '7d' })).toEqual(disabled);
        expect(await fetchMachineProcessesViaMachineRpc(processes)).toEqual(disabled);
        expect(rpc.machine).not.toHaveBeenCalled();
        rpc.machine.mockResolvedValue({ changed: false });
        expect(await watchMachineVitalsViaMachineRpc(vitals)).toEqual({ ok: true, value: { changed: false } });
        expect(await watchMachineProcessesViaMachineRpc(processes)).toEqual({ ok: true, value: { changed: false } });
        expect(rpc.machine.mock.calls.map(call => call[0].method)).toEqual([RPC_METHODS.DAEMON_VITALS_WATCH, RPC_METHODS.DAEMON_PROCESSES_WATCH]);
    });
    it('returns the same Vitals, history and Processes facts through warmed Actions without adding inventory requests', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
        const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        // The running UI has already activated this Home's Account settings.
        const scope = { serverId, accountId: 'owner' };
        storage.setState({ settingsScope: scope, profileScope: scope });
        storage.getState().applySettingsForScope(scope, { ...storage.getState().settings,
            actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {} }) }, 1);
        const snapshot = { state: 'unavailable', sample: null, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        const history = { range: '1h', bucketMs: 60_000, points: [], today: { rxBytes: 0, txBytes: 0 } };
        const processes = { v: 1, machineId: 'm', capturedAtMs: 1000, state: 'live', platform: 'linux', evidenceModel: 'fenced', owners: [], leftBehind: [],
            totals: { happier: { processCount: 0, memoryBytes: 0 }, leftBehind: { processCount: 0, memoryBytes: 0 } } };
        const answerByMethod = new Map<string, unknown>([[RPC_METHODS.MACHINES_VITALS_GET, snapshot],
            [RPC_METHODS.MACHINES_VITALS_HISTORY_GET, history], [RPC_METHODS.MACHINES_PROCESSES_LIST, processes]]);
        rpc.machine.mockImplementation(async (request: { method: string }) => answerByMethod.get(request.method));
        const readers = [
            { method: RPC_METHODS.MACHINES_VITALS_GET, payload: { machineId: 'm', view: 'summary' },
                read: () => fetchMachineVitalsViaMachineRpc({ serverId, machineId: 'm', view: 'summary' }), answer: snapshot },
            { method: RPC_METHODS.MACHINES_VITALS_HISTORY_GET, payload: { machineId: 'm', range: '1h' },
                read: () => fetchMachineVitalsHistoryViaMachineRpc({ serverId, machineId: 'm', range: '1h' }), answer: history },
            { method: RPC_METHODS.MACHINES_PROCESSES_LIST, payload: { machineId: 'm', scope: 'happier', view: 'tree' },
                read: () => fetchMachineProcessesViaMachineRpc({ serverId, accountId: 'owner', machineId: 'm', scope: 'happier', view: 'tree' }), answer: processes },
        ];
        for (const row of readers) for (let i = 0; i < 5; i++) await row.read();
        const inventoryRequests = () => homes.requests.filter(request => request.path === '/v1/machines');
        const inventoryRequestsBefore = inventoryRequests().length;
        const measurements = [];
        for (const row of readers) {
            const directAt = performance.now();
            for (let i = 0; i < 40; i++) expect(await machineRpcWithServerScope({ serverId, machineId: 'm', method: row.method, payload: row.payload })).toEqual(row.answer);
            const directMs = (performance.now() - directAt) / 40;
            const actionTimes: number[] = [];
            for (let i = 0; i < 40; i++) {
                const actionAt = performance.now();
                const result = await row.read();
                actionTimes.push(performance.now() - actionAt);
                expect(result).toEqual({ ok: true, value: row.answer });
            }
            actionTimes.sort((a, b) => a - b);
            measurements.push({ method: row.method, directMs, actionMeanMs: actionTimes.reduce((sum, time) => sum + time, 0) / actionTimes.length,
                actionP50Ms: actionTimes[20], actionP95Ms: actionTimes[38] });
        }
        expect(inventoryRequests().length).toBe(inventoryRequestsBefore);
        console.info('FX26 warmed read timings (real Action logic, network boundary in memory)', JSON.stringify(measurements));
    });
    it('reaches the admitted machine family and preserves target/account capture and real waiver policy', async () => {
        const answer = { v: 1, machineId: 'm', capturedAtMs: 1000, state: 'live', platform: 'linux', evidenceModel: 'fenced', owners: [], leftBehind: [],
            totals: { happier: { processCount: 0, memoryBytes: 0 }, leftBehind: { processCount: 0, memoryBytes: 0 } } };
        homes.answer(savedHomeId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.processes.kill': ['ui'], 'machines.processes.leftBehind.cleanUp': ['ui'] } },
        } }, version: 1 } });
        rpc.machine.mockResolvedValueOnce(answer);
        const executor = createDefaultActionExecutor();
        const context = { serverId, expectedAccountId: 'owner', surface: 'ui' as const };
        expect(await executor.execute('machines.processes.list', { machineId: 'm' }, context)).toEqual({ ok: true, result: answer });
        expect(rpc.machine.mock.calls[0][0]).toMatchObject({ serverId, accountId: 'owner', machineId: 'm', method: RPC_METHODS.MACHINES_PROCESSES_LIST,
            payload: { machineId: 'm', serverId }, preferScoped: true });
        const result = { status: 'ended', outcomes: [{ ref: 'r', outcome: 'ended', freedBytes: 40 }] };
        rpc.machine.mockResolvedValueOnce(result);
        expect(await executeMachineProcessesActionV1('machines.processes.kill', kill, { ...context, actionRequestId: 'captured-kill' })).toEqual({ ok: true, result });
        expect(rpc.machine.mock.calls[1][0]).toMatchObject({ serverId, accountId: 'owner', method: RPC_METHODS.MACHINES_PROCESSES_KILL, payload: { ...kill, serverId }, requestId: 'captured-kill' });
        const cleanUp = { ended: [{ ref: 'vite', freedBytes: 100 }], skipped: [] };
        rpc.machine.mockResolvedValueOnce(cleanUp);
        const rows = ['vite', 'sleep'].map((name, index) => ({ rowId: name, ref: name, name, pid: index + 20, startedAtMs: 1,
            level: 'left_behind' as const, memoryBytes: 100, memoryKind: 'rss' as const, owner: { kind: 'session' as const, sessionId: 's' }, confirmedAtMs: 100 }));
        expect(await executeMachineProcessesLeftBehindCleanUpV1('m', rows, { query: 'vite' }, context)).toEqual({ ok: true, result: cleanUp });
        expect(rpc.machine.mock.calls[2][0]).toMatchObject({ method: RPC_METHODS.MACHINES_PROCESSES_LEFT_BEHIND_CLEAN_UP,
            payload: { machineId: 'm', serverId, refs: ['vite'] } });
        const priorCalls = rpc.machine.mock.calls.length;
        expect(await executor.execute('machines.processes.list', { machineId: 'm', serverId: 'different' }, context)).toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
        expect(rpc.machine.mock.calls).toHaveLength(priorCalls);
    });
    it('confirms the person’s Process Action before any effect without creating a self-approval Artifact', async () => {
        await homes.requireUiApproval(savedHomeId, 'machines.processes.kill');
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear();
        vi.mocked(Modal.confirm).mockImplementationOnce(async () => {
            expect(rpc.machine).not.toHaveBeenCalled();
            expect(homes.artifacts(savedHomeId).list()).toEqual([]);
            return true;
        });
        const result = { status: 'ended', outcomes: [{ ref: 'r', outcome: 'ended', freedBytes: 40 }] };
        rpc.machine.mockResolvedValueOnce(result);
        const outcome = await createDefaultActionExecutor().execute('machines.processes.kill', kill, {
            serverId, expectedAccountId: 'owner', surface: 'ui', actionRequestId: 'review-kill',
        });
        expect(outcome).toEqual({ ok: true, result });
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(rpc.machine).toHaveBeenCalledOnce();
        expect(homes.artifacts(savedHomeId).list()).toEqual([]);
    });
    it('resolves an explicit Process Action Home from its input rather than the focused Home', async () => {
        const targetHome = await homes.addHome({ name: 'Background Home', serverUrl: 'https://background-processes.test', accountId: 'background-owner', currentAccount: true, active: false });
        const answer = { v: 1, machineId: 'm', capturedAtMs: 1000, state: 'live', platform: 'linux', evidenceModel: 'fenced', owners: [], leftBehind: [],
            totals: { happier: { processCount: 0, memoryBytes: 0 }, leftBehind: { processCount: 0, memoryBytes: 0 } } };
        rpc.machine.mockResolvedValueOnce(answer);
        expect(await createDefaultActionExecutor().execute('machines.processes.list', { machineId: 'm', serverId: targetHome }, { surface: 'ui' }))
            .toEqual({ ok: true, result: answer });
        expect(rpc.machine.mock.calls[0][0]).toMatchObject({ serverId: targetHome, accountId: 'background-owner', machineId: 'm' });
    });
    it.each(['accept', 'decline', 'retire', 'wrong_machine', 'wrong_home', 'missing_target'] as const)
    ('joins the actual Service review only for the bound Process machine and current scope (%s)', async decision => {
        homes.answer(savedHomeId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'localServices.launcher.start': ['ui'] } },
        } }, version: 1 } });
        const machineId = decision === 'wrong_machine' ? 'other' : 'm';
        const workspace = { serverId: decision === 'wrong_home' ? 'different-home' : serverId, machineId, workspaceId: 'w', rootPath: '/accepted' };
        const request = { machineId, targetId: 'managed:preview', workspace, declaration: { workspaceRefId: 'w', selection: { kind: 'manifest' as const, name: 'preview' } }, expectedEffectDigest: 'a'.repeat(64) };
        const target = { id: request.targetId, machineId, workspace, declaration: request.declaration, title: 'Actual native Preview',
            source: 'managed_service' as const, sourceClass: { kind: 'managed_service' as const, managedServiceId: 'preview' },
            confidence: 'medium' as const, state: 'available' as const, actions: ['start' as const] };
        const snapshot = { v: 1 as const, machineId, updatedAt: 1000, targets: decision === 'missing_target' ? [] : [target] };
        const response = { protocolVersion: 1 as const, machineId, targetId: request.targetId, status: 'denied' as const,
            reasonCode: 'project_service_effect_changed', reviewedEffect: { v: 1, purpose: 'service' }, reviewedEffectDigest: 'b'.repeat(64), snapshot };
        rpc.machine.mockResolvedValueOnce({ status: 'refused', reasonCode: response.reasonCode, serviceStart: { request, response } });
        rpc.machine.mockResolvedValueOnce({ protocolVersion: 1, machineId, targetId: request.targetId, status: 'succeeded', snapshot });
        let current = true;
        const reviewEffect = vi.fn(async (_review: unknown) => { if (decision === 'retire') current = false; return decision !== 'decline'; });
        const outcome = await executeMachineProcessesStartAgainV1({ machineId: 'm', ref: 'service-ref' }, { serverId, expectedAccountId: 'owner' }, {
            runtimeActionExecute: createFrontDoorRuntimeActionExecutor(), isCurrent: () => current, reviewEffect,
        });
        expect(reviewEffect).toHaveBeenCalledTimes(['accept', 'decline', 'retire'].includes(decision) ? 1 : 0);
        expect(rpc.machine.mock.calls).toHaveLength(decision === 'accept' ? 2 : 1);
        if (decision === 'accept') {
            expect(reviewEffect.mock.calls[0][0]).toMatchObject({ target, reviewedEffectDigest: 'b'.repeat(64) });
            expect(rpc.machine.mock.calls[1][0]).toMatchObject({ machineId: 'm', payload: { ...request, expectedEffectDigest: 'b'.repeat(64) } });
            expect(outcome.processAction).toEqual({ ok: true, result: { status: 'started' } });
            expect(outcome.serviceStartResponse).toMatchObject({ status: 'succeeded' });
        } else expect(outcome.processAction).toMatchObject({ ok: true, result: { status: 'refused' } });
    });
});
