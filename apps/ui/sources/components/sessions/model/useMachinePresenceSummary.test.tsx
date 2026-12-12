import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMachineFixture, createSessionListRenderableSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import * as serverProfiles from '@/sync/domains/server/serverProfiles';
import {
    clearMachineRequestReachabilityForTest,
    recordMachineRequestFailed,
    recordMachineRequestSucceeded,
    withdrawMachinePresenceForScope,
    resolveMachineReachability,
} from '@/sync/domains/machines/reachability/machineReachability';
const home = createHomeGovernanceHarness();
const serverId = 'srv_presence';
installHomeGovernanceBoundaries(home);
const { storage } = await import('@/sync/domains/state/storageStore');
const { useMachinePresenceSummary, useMachinePresenceSummaries, useMachinePresenceMembership, useMachinePresenceSnapshot, useMachineCliUpdateFacts } = await import('@/sync/domains/machines/reachability/useMachinePresenceSummary');
const { useServerCredentialAccountScopeBinding, useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');

beforeEach(async () => {
    await home.reset();
    await home.addHome({ name: 'Presence Home', serverUrl: 'https://presence.example.test',
        serverIdentityId: serverId, accountId: 'account-a' });
});

afterEach(async () => {
    clearMachineRequestReachabilityForTest();
    standardCleanup();
    vi.useRealTimers();
    await home.reset();
});

describe('reactive Machine presence', () => {
    it('shows a cold managed Session row wake from published Machine facts without loading input bodies', async () => {
        const { useSessionManagedWakeStatus } = await import('@/components/sessions/pending/useSessionManagedWakeStatus');
        const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
        const session = createSessionListRenderableSessionFixture({ id: 'cold-managed', encryptionMode: 'plain',
            active: false, activeAt: 1, presence: 1, pendingCount: 1,
            pendingActivationAuthorization: { status: 'waiting', requestId: 'accepted-input', requestedAt: 10,
                managedWakeTargetV1: { homeId: serverId, managedId: 'managed-row', enrolledMachineId: 'guest',
                    expectedIntentRevision: 1, reason: 'admitted-work',
                    origin: { kind: 'session-input', session: { homeId: serverId, sessionId: 'cold-managed' },
                        pendingRequestId: 'accepted-input', requestedAt: 10 } } } });
        const machine = createMachineFixture({ id: 'guest', active: false, activeAt: 0, presenceProtocolVersion: 1,
            managedInputRuntime: { nativeReady: false, wakeState: 'starting', state: 'starting' } });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        const hook = await renderHook(() => {
            const facts = useSessionManagedWakeStatus(session, serverId);
            return getSessionStatus(session, 20, facts ?? {});
        });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ state: 'resuming', isConnected: false }));
            await act(async () => storage.getState().applyMachines([{ ...machine,
                managedInputRuntime: { nativeReady: false, wakeState: 'asleep', state: 'asleep' } }], false, { sourceServerId: serverId }));
            expect(hook.getCurrent()).toMatchObject({ state: 'pending_input', isConnected: false });
            await act(async () => storage.getState().applyMachines([{ ...machine,
                managedInputRuntime: { nativeReady: true, wakeState: null, state: null } }], false, { sourceServerId: serverId }));
            expect(hook.getCurrent()).toMatchObject({ state: 'pending_input', isConnected: false });
            expect(home.requests.filter(request => request.path.includes('/pending') || request.path.includes('/managed-machines'))).toEqual([]);
            expect(storage.getState().sessionPending[session.id]).toBeUndefined();
        } finally { await hook.unmount(); }
    });

    it('renders a Session row without a managed-wake Machine once, binding no Home Account for it', async () => {
        // Every mounted Session row reads its managed-wake Machine; most rows have none. Measured live: each such row
        // rendered a second time once its own Account binding resolved, for a read that observes nothing.
        const { useSessionManagedWakeStatus } = await import('@/components/sessions/pending/useSessionManagedWakeStatus');
        const session = createSessionListRenderableSessionFixture({ id: 'plain-row', encryptionMode: 'plain', active: false });
        let renders = 0;
        const hook = await renderHook(() => { renders += 1; return useSessionManagedWakeStatus(session, serverId); });
        try {
            const bound = await renderHook(() => useServerCredentialAccountScopeBinding(serverId).binding);
            await waitForHomeGovernance(() => expect(bound.getCurrent()).not.toBeNull());
            await bound.unmount();
            expect(hook.getCurrent()).toBeNull();
            expect(renders).toBe(1);
        } finally { await hook.unmount(); }
    });

    it('attaches no default Session-row readers and wakes only the row that acquires demand', async () => {
        const [{ renderScreen }, subscriptions, locale, requests, homeRuntime, { sessionListRuntimeClock },
            { useSessionProjectScmSummarySelection }, { useWorkflowSessionOccurrence }, { useSessionManagedWakeStatus },
            { projectManager }, { createSessionFixture }, { workflowRunRowFromSummary },
            { createWorkflowRunSummaryFixture, createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture },
            { WorkflowRunGetResultV1Schema }] = await Promise.all([
            import('@/dev/testkit/render/renderScreen'), import('@/sync/domains/state/storageSubscriptions'),
            import('@/text/preferredLanguage'), import('@/sync/domains/machines/reachability/machineReachability'),
            import('@/sync/domains/server/serverRuntime'), import('@/hooks/session/sessionListRuntimeClock'),
            import('@/sync/store/scmHooks'), import('@/components/sessions/shell/row/useWorkflowSessionOccurrence'),
            import('@/components/sessions/pending/useSessionManagedWakeStatus'),
            import('@/sync/runtime/orchestration/projectManager'), import('@/dev/testkit/fixtures/sessionFixtures'),
            import('@/sync/store/domains/workflowRuns'), import('@/dev/testkit/fixtures/workflowRunFixtures'),
            import('@happier-dev/protocol/workflows/actionsV1'),
        ]);
        const storeSubscribe = vi.spyOn(subscriptions, 'subscribeStoragePaths');
        const localeSubscribe = vi.spyOn(locale, 'subscribePreferredLanguage');
        const subscribeReachability = requests.subscribeMachineRequestReachability;
        let liveReachabilityReaders = 0;
        const reachabilitySubscribe = vi.spyOn(requests, 'subscribeMachineRequestReachability').mockImplementation(listener => {
            liveReachabilityReaders++;
            const stop = subscribeReachability(listener);
            return () => { liveReachabilityReaders--; stop(); };
        });
        const clockSubscribe = vi.spyOn(sessionListRuntimeClock, 'subscribeWake');
        const homeSubscribe = vi.spyOn(homeRuntime, 'subscribeActiveServer');
        const profileSubscribe = vi.spyOn(serverProfiles, 'subscribeServerProfiles');
        const scmSubscribe = vi.spyOn(projectManager, 'subscribeScmSnapshots');
        const readers = [storeSubscribe, localeSubscribe, reachabilitySubscribe, clockSubscribe, homeSubscribe, profileSubscribe, scmSubscribe];
        const attachmentCounts = () => readers.map(spy => spy.mock.calls.length);
        const rowIds = Array.from({ length: 24 }, (_, index) => `row-${index}`);
        const renders = new Map<string, number>();
        const machine = createMachineFixture({ id: 'row-machine', active: false, activeAt: 0,
            managedInputRuntime: { nativeReady: false, wakeState: 'starting', state: 'starting' } });
        const sessionId = rowIds[0]!;
        const session = createSessionFixture({ id: sessionId, serverId,
            metadata: { machineId: machine.id, path: '/repo', host: 'host', sessionDirectoryV1: { v: 1, kind: 'managed' } } });
        const run = createWorkflowRunSummaryFixture({ id: 'row-run' });
        const definition = createWorkflowDefinitionFixture();
        const detail = WorkflowRunGetResultV1Schema.parse({ run, definition, authoredDefinition: definition,
            callerAccess: { canEdit: true }, checkpoint: null, acceptedContext: {
                startedBy: 'user', source: { kind: 'inline' }, inputs: {}, machineId: machine.id,
                executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
                workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' },
            } });
        const invocation = createWorkflowInvocationIndexFixture({ id: 'row-step', runId: run.id, lifecycle: 'running' });
        const createRow = (id: string, enabled: boolean) => createSessionListRenderableSessionFixture({
            id, encryptionMode: 'plain', active: false, pendingCount: enabled ? 1 : 0,
            ...(enabled ? { pendingActivationAuthorization: { status: 'waiting', requestId: 'accepted-input', requestedAt: 10,
                managedWakeTargetV1: { homeId: serverId, managedId: 'managed-row', enrolledMachineId: machine.id,
                    expectedIntentRevision: 1, reason: 'admitted-work',
                    origin: { kind: 'session-input', session: { homeId: serverId, sessionId: id },
                        pendingRequestId: 'accepted-input', requestedAt: 10 } } } } : {}),
        });
        let machineState: string | null | undefined;
        let stepTitle: string | undefined;
        const Row = React.memo(({ id, enabled, homeId }: { id: string; enabled: boolean; homeId: string }) => {
            renders.set(id, (renders.get(id) ?? 0) + 1);
            useSessionProjectScmSummarySelection(enabled ? id : null, homeId, snapshot => snapshot);
            const occurrence = useWorkflowSessionOccurrence({ sessionId: id, serverId: homeId, enabled,
                origin: enabled ? { kind: 'run_step', runId: run.id } : undefined });
            const wake = useSessionManagedWakeStatus(createRow(id, enabled), homeId);
            if (enabled) {
                machineState = wake?.managedWakeMachine?.state;
                stepTitle = occurrence?.title;
            }
            return null;
        });
        const rows = (enableFirst: boolean) => <>{rowIds.map((id, index) =>
            <Row key={id} id={id} enabled={enableFirst && index === 0} homeId={index < 12 ? serverId : 'other-home'} />)}</>;
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        storage.setState({ profileScope: { serverId, accountId: 'account-a' } });
        storage.getState().applySessions([session]);
        storage.getState().upsertWorkflowRuns([{ ...workflowRunRowFromSummary(run, null), detail }]);
        storage.getState().upsertWorkflowRunInvocation({ runId: run.id, parentRevision: run.revision,
            invocation: { ...invocation, opened: { index: invocation, parentRevision: run.revision,
                progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: invocation.attempt,
                    logicalInvocationRecordId: invocation.id, invocationPath: { blockId: 'analyze', scope: [] },
                    execution: { kind: 'session', sessionId, localInputId: 'row-input' } } } } });
        readers.forEach(spy => spy.mockClear());
        const screen = await renderScreen(rows(false));
        try {
            expect.soft(attachmentCounts()).toEqual([0, 0, 0, 0, 0, 0, 0]);
            expect([...renders.values()]).toEqual(rowIds.map(() => 1));
            readers.forEach(spy => spy.mockClear());
            await screen.update(rows(true));
            await waitForHomeGovernance(() => expect(machineState).toBe('starting'));
            expect(stepTitle).toBeTruthy();
            expect(scmSubscribe).toHaveBeenCalledTimes(1);
            expect(localeSubscribe).toHaveBeenCalledTimes(1);
            expect(liveReachabilityReaders).toBe(1);
            const firstRenders = renders.get(sessionId)!;
            await act(async () => locale.commitPreferredLanguage(locale.getPreferredLanguage() === 'fr' ? 'en' : 'fr'));
            expect(renders.get(sessionId)).toBe(firstRenders + 1);
            await act(async () => storage.getState().applyMachines([{ ...machine,
                managedInputRuntime: { nativeReady: false, wakeState: 'asleep', state: 'asleep' } }], false, { sourceServerId: serverId }));
            expect(machineState).toBe('asleep');
            expect(renders.get(sessionId)).toBe(firstRenders + 2);
            expect(rowIds.slice(1).map(id => renders.get(id))).toEqual(rowIds.slice(1).map(() => 1));
        } finally {
            await screen.unmount();
            readers.forEach(spy => spy.mockRestore());
            locale.commitPreferredLanguage(null);
            projectManager.removeSession(sessionId);
        }
    });

    it('keeps empty Machine observations inert while a real Home credential resolves', async () => {
        let observations = 0;
        const hook = await renderHook(() => {
            observations++;
            return {
                absent: useMachinePresenceSummary(serverId, null),
                blank: useMachinePresenceSummaries(serverId, [' ', '']),
            };
        });
        try {
            const owner = await renderHook(() => useServerCredentialAccountScopeBinding(serverId).binding);
            try {
                await waitForHomeGovernance(() => expect(owner.getCurrent()).not.toBeNull());
            } finally { await owner.unmount(); }
            expect(hook.getCurrent().absent).toMatchObject({ reachability: 'unknown', machineIsKnown: false });
            expect(hook.getCurrent().blank.map(row => row.reachability)).toEqual(['unknown', 'unknown']);
            expect(observations).toBe(1);
        } finally { await hook.unmount(); }
    });

    it('does not resolve a Home inventory until a mounted consumer demands a Machine', async () => {
        const machine = createMachineFixture({ id: 'demanded-machine', activeAt: Date.now() });
        machine.metadata = { ...machine.metadata!, displayName: 'Demanded Machine' };
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        let inventoryReads = 0;
        const inventories = storage.getState().machineListByServerId;
        storage.setState({ machineListByServerId: new Proxy(inventories, {
            get(target, property, receiver) {
                if (property === serverId) inventoryReads += 1;
                return Reflect.get(target, property, receiver);
            },
        }) });
        // The direct snapshot writer reconciles the Machine records of the map it was just handed;
        // only reads by a mounted consumer count.
        inventoryReads = 0;
        const hook = await renderHook(() => {
            const [ids, setIds] = React.useState<readonly string[]>([]);
            return { summaries: useMachinePresenceSummaries(serverId, ids, null), setIds };
        });
        try {
            expect(hook.getCurrent().summaries).toEqual([]);
            expect(inventoryReads).toBe(0);
            await act(async () => { hook.getCurrent().setIds([machine.id]); });
            expect(hook.getCurrent().summaries[0]).toMatchObject({ name: machine.metadata!.displayName, machineIsKnown: true });
            expect(inventoryReads).toBeGreaterThan(0);
        } finally { await hook.unmount(); }
    });

    it('does not derive a selected Machine summary for another row or Home', async () => {
        let nameReads = 0;
        const selected = createMachineFixture({ id: 'selected', activeAt: Date.now() });
        const name = selected.metadata!.displayName;
        selected.metadata = new Proxy(selected.metadata!, { get(target, property, receiver) {
            if (property === 'displayName') nameReads += 1;
            return Reflect.get(target, property, receiver);
        } });
        const neighbors = Array.from({ length: 127 }, (_, index) => createMachineFixture({ id: `neighbor-${index}`, activeAt: Date.now() }));
        storage.getState().applyMachines([...neighbors, selected], true, { sourceServerId: serverId });
        let rowVisits = 0;
        const inventory = storage.getState().machineListByServerId[serverId]!;
        const measuredInventory = new Proxy(inventory, { get(target, property, receiver) {
            if (typeof property === 'string' && /^\d+$/.test(property)) rowVisits += 1;
            return Reflect.get(target, property, receiver);
        } });
        storage.setState(state => ({
            machineListByServerId: { ...state.machineListByServerId, [serverId]: measuredInventory },
            machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: 'idle' },
        }));
        let renders = 0;
        const hook = await renderHook(() => { renders += 1; return useMachinePresenceSummary(serverId, selected.id); });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().reachability).toBe('reachable'));
            expect(nameReads).toBeGreaterThan(0);
            expect(rowVisits).toBeGreaterThan(0);
            const summary = hook.getCurrent();
            const beforeRenders = renders;
            nameReads = 0;
            rowVisits = 0;
            for (let index = 0; index < 8; index += 1) await act(async () => {
                storage.getState().applyMachines([createMachineFixture({ id: `foreign-${index}` })], false, { sourceServerId: 'foreign-home' });
            });
            const foreignRowVisits = rowVisits;
            for (let index = 0; index < 8; index += 1) await act(async () => {
                storage.getState().applyMachines([{ ...neighbors[index]!, metadataVersion: 2,
                    metadata: { ...neighbors[index]!.metadata!, displayName: `Changed neighbor ${index}` } }], false, { sourceServerId: serverId });
            });
            await act(async () => { recordMachineRequestFailed({ serverId: 'foreign-home', accountId: 'foreign-account', machineId: 'foreign-0' }); });
            console.info('PERF_D4_SELECTED_MACHINE_COUNTS', JSON.stringify({ machines: 128, foreignArrivals: 8,
                otherRowArrivals: 8, foreignRequestChanges: 1, foreignRowVisits, nameReads, renders: renders - beforeRenders }));
            expect(foreignRowVisits).toBe(0);
            expect(hook.getCurrent()).toBe(summary);
            expect(renders).toBe(beforeRenders);
            expect(nameReads).toBe(0);
            await act(async () => {
                storage.getState().applyMachines([{ ...selected, metadataVersion: 3,
                    metadata: { ...selected.metadata!, displayName: `${name} updated` } }], false, { sourceServerId: serverId });
            });
            expect(hook.getCurrent().name).toBe(`${name} updated`);
        } finally { await hook.unmount(); }
    });

    it('keeps a whitespace-normalized target current for row and request changes', async () => {
        const machine = createMachineFixture({ id: 'trimmed-target', activeAt: Date.now(), presenceProtocolVersion: 1 });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        const hook = await renderHook(() => useMachinePresenceSummary(serverId, ` ${machine.id} `));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().reachability).toBe('reachable'));
            await act(async () => storage.getState().applyMachines([{ ...machine, metadataVersion: 2,
                metadata: { ...machine.metadata!, displayName: 'Trimmed target renamed' } }], false, { sourceServerId: serverId }));
            expect(hook.getCurrent().name).toBe('Trimmed target renamed');
            await act(async () => { recordMachineRequestFailed({ serverId, accountId: 'account-a', machineId: machine.id }); });
            expect(hook.getCurrent().reachability).toBe('unreachable');
            expect(hook.getCurrent().lastSeenAt).toBeNull();
            await act(async () => storage.getState().applyMachineActivityUpdates([
                { id: machine.id, active: false, activeAt: machine.activeAt },
            ], { sourceServerId: serverId }));
            expect(hook.getCurrent().lastSeenAt).toBe(machine.activeAt);
        } finally { await hook.unmount(); }
    });

    it('withdraws the active-Home fallback when selection moves without a Machine publication', async () => {
        const otherHome = await home.addHome({ name: 'Other fallback Home', serverUrl: 'https://fallback-other.example.test',
            serverIdentityId: 'srv_other_fallback', accountId: 'account-b', active: false });
        const machine = createMachineFixture({ id: 'active-only', activeAt: Date.now() });
        publishMachineActivityForTest([machine]);
        storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: {}, machineListStatusByServerId: {} });
        const hook = await renderHook(() => useMachinePresenceSummary(serverId, machine.id));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().reachability).toBe('reachable'));
            const before = storage.getState();
            await act(async () => { await serverProfiles.setActiveServerId(otherHome, { scope: 'device' }); });
            expect(storage.getState().machines).toBe(before.machines);
            expect(storage.getState().machineListByServerId).toBe(before.machineListByServerId);
            expect(hook.getCurrent()).toMatchObject({ name: null, reachability: 'unknown', machineIsKnown: false });
        } finally { await hook.unmount(); }
    });

    it.each(['request', 'deadline'] as const)('catches a %s transition between the initial read and subscription', async transition => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const now = Date.now();
        vi.setSystemTime(now);
        const machine = createMachineFixture({ id: 'subscription-race', activeAt: now });
        const scope = { serverId, accountId: 'account-a' };
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        const targets = [{ serverId, machineIds: [machine.id] }];
        publishMachineActivityForTest([machine]);
        const readMachines = () => [machine];
        const readSnapshot = (at: number) => resolveMachineReachability(scope, machine, at);
        const hook = await renderHook(() => {
            React.useLayoutEffect(() => {
                if (transition === 'request') recordMachineRequestFailed({ ...scope, machineId: machine.id });
                else vi.setSystemTime(now + 100_000);
            }, []);
            return useMachinePresenceSnapshot(readMachines, readSnapshot, targets);
        });
        try { expect(hook.getCurrent()).toBe('unreachable'); }
        finally { await hook.unmount(); }
    });

    it('retains answered presence until fresh activity changes summary and membership', async () => {
        const scope = { serverId, accountId: 'account-a' };
        const now = Date.now();
        const machine = createMachineFixture({ id: 'reconnecting-machine', active: true, activeAt: now });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        const hook = await renderHook(() => ({
            summary: useMachinePresenceSummary(serverId, machine.id),
            membership: useMachinePresenceMembership(serverId),
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().summary.reachability).toBe('reachable'));
        const name = hook.getCurrent().summary.name;
        try {
            await act(async () => { withdrawMachinePresenceForScope(scope); });
            expect(hook.getCurrent().summary).toMatchObject({ name, reachability: 'reachable', lastSeenAt: null });
            expect(hook.getCurrent().membership.onlineMachineIds).toEqual([machine.id]);
            expect(hook.getCurrent().membership.selectableMachineIds).toEqual([machine.id]);
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(now + 97_000);
            await act(async () => {
                storage.getState().applyMachines([{ ...machine, active: false, activeAt: now + 1 }], false, { sourceServerId: serverId });
            });
            expect(hook.getCurrent().summary).toMatchObject({ name, reachability: 'unreachable', lastSeenAt: now + 1 });
            expect(hook.getCurrent().membership.onlineMachineIds).toEqual([]);
            await act(async () => {
                storage.getState().applyMachines([{ ...machine, activeAt: Date.now() }], false, { sourceServerId: serverId });
            });
            expect(hook.getCurrent().summary.reachability).toBe('reachable');
            expect(hook.getCurrent().membership.onlineMachineIds).toEqual([machine.id]);
        } finally { await hook.unmount(); }
    });
    it('does not reacquire the profile resolver per Machine in presence snapshots', async () => {
        const rows = Array.from({ length: 100 }, (_, index) => createMachineFixture({ id: `perf-b3-${index}`, activeAt: Date.now() }));
        storage.getState().applyMachines(rows, true, { sourceServerId: serverId });
        const ids = rows.map(row => row.id);
        const owner = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
        await waitForHomeGovernance(() => expect(owner.getCurrent().binding).not.toBeNull());
        const lifetime = owner.getCurrent().binding!;
        const hook = await renderHook(() => ({
            membership: useMachinePresenceMembership(serverId, lifetime),
            summaries: useMachinePresenceSummaries(serverId, ids),
        }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().summaries.every(row => row.reachability === 'reachable')).toBe(true));
        const resolve = vi.spyOn(serverProfiles, 'resolveServerProfileScopeIdForIdentifier');
        try {
            for (let index = 0; index < 3; index++) await act(async () => {
                storage.setState(state => ({ machineListByServerId: { ...state.machineListByServerId } }));
            });
            expect(resolve).not.toHaveBeenCalled();
            expect(hook.getCurrent().membership.onlineMachineIds).toHaveLength(100);
        } finally { resolve.mockRestore(); await hook.unmount(); await owner.unmount(); }
    });

    it('selects a full Home in linear inventory visits when an observed row changes', async () => {
        const rows = Array.from({ length: 100 }, (_, index) => createMachineFixture({ id: `bulk-presence-${index}`, activeAt: Date.now() }));
        storage.getState().applyMachines(rows, true, { sourceServerId: serverId });
        storage.setState(state => ({ machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: 'idle' } }));
        const ids = rows.map(row => row.id);
        const hook = await renderHook(() => useMachinePresenceSummaries(serverId, ids));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().every(row => row.reachability === 'reachable')).toBe(true));
            const firstName = hook.getCurrent()[0]!.name;
            const current = storage.getState().machineListByServerId[serverId]!;
            const changed = current.map((row, index) => index === 99 ? { ...row, metadataVersion: 2,
                metadata: { ...row.metadata!, displayName: 'Changed last Machine' } } : row);
            let rowVisits = 0;
            const measured = new Proxy(changed, { get(target, property, receiver) {
                if (typeof property === 'string' && /^\d+$/.test(property)) rowVisits += 1;
                return Reflect.get(target, property, receiver);
            } });
            await act(async () => storage.setState(state => ({ machineListByServerId: { ...state.machineListByServerId, [serverId]: measured } })));
            console.info('PERF_D4_BULK_PRESENCE_COUNTS', JSON.stringify({ machines: rows.length, selectedIds: ids.length, ownHomeArrivals: 1, rowVisits }));
            expect(hook.getCurrent()[99]!.name).toBe('Changed last Machine');
            // One changed-Home publication needs the selected input, deadline and
            // presentation passes; none may search the entire array per requested ID.
            expect(rowVisits).toBeLessThanOrEqual(3 * rows.length);
            await act(async () => storage.setState(state => ({ machineListByServerId: { ...state.machineListByServerId,
                [serverId]: [...changed, { ...changed[0]!, metadata: { ...changed[0]!.metadata!, displayName: 'Later duplicate must not win' } }],
            } })));
            expect(hook.getCurrent()[0]!.name).toBe(firstName);
        } finally { await hook.unmount(); }
    });
    it('derives one Home membership per fleet change however many consumers are mounted', async () => {
        const rows = Array.from({ length: 64 }, (_, index) => createMachineFixture({ id: `shared-membership-${index}`, activeAt: Date.now() }));
        const visitsFor = async (consumers: number) => {
            storage.getState().applyMachines(rows, true, { sourceServerId: serverId });
            storage.setState(state => ({ machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: 'idle' } }));
            const hook = await renderHook(() => Array.from({ length: consumers }, () => useMachinePresenceMembership(serverId)));
            try {
                await waitForHomeGovernance(() => expect(hook.getCurrent()[0]!.onlineMachineIds).toHaveLength(rows.length));
                let rowVisits = 0;
                for (let change = 0; change < 4; change += 1) {
                    const current = storage.getState().machineListByServerId[serverId]!;
                    const changed = current.map((row, index) => index === change ? { ...row, metadataVersion: 10 + change,
                        metadata: { ...row.metadata!, displayName: `Renamed ${consumers}-${change}` } } : row);
                    const measured = new Proxy(changed, { get(target, property, receiver) {
                        if (typeof property === 'string' && /^\d+$/.test(property)) rowVisits += 1;
                        return Reflect.get(target, property, receiver);
                    } });
                    await act(async () => storage.setState(state => ({ machineListByServerId: { ...state.machineListByServerId, [serverId]: measured } })));
                }
                const first = hook.getCurrent()[0]!;
                return { rowVisits, shared: hook.getCurrent().every(value => value === first) };
            } finally { await hook.unmount(); }
        };
        const one = await visitsFor(1);
        const five = await visitsFor(5);
        console.info('P03_UI_A_SHARED_MEMBERSHIP_COUNTS', JSON.stringify({ machines: rows.length, changes: 4, oneConsumerRowVisits: one, fiveConsumerRowVisits: five }));
        expect(one.rowVisits).toBeGreaterThan(0);
        expect(five.rowVisits).toBe(one.rowVisits);
        expect(five.shared).toBe(true);
    });
    it('visits one of 400 shared Home memberships on a content push and none for foreign changes', async () => {
        const scope = { serverId, accountId: 'account-a' };
        const foreign = { serverId: 'presence-other-home', accountId: 'account-b' };
        const rows = Array.from({ length: 400 }, (_, index) =>
            createMachineFixture({ id: `exact-membership-${index}`, activeAt: Date.now() }));
        await publishMachineInventoryForTest(scope, rows);
        await publishMachineInventoryForTest(foreign, [rows[0]!]);
        const presence = await import('@/sync/domains/machines/reachability/machineReachability');
        const visits = vi.spyOn(presence, 'readMachineRequestReachabilityObservation');
        const publish = (next: typeof rows, target = scope, replace = false) => act(async () => {
            storage.getState().applyMachines(next, replace, { sourceServerId: target.serverId, sourceAccountId: target.accountId });
        });
        const hook = await renderHook(() => [useMachinePresenceMembership(serverId), useMachinePresenceMembership(serverId)]);
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent()[0]!.selectableMachineIds).toHaveLength(400));
            const initial = hook.getCurrent()[0]!;
            const ownRow = () => storage.getState().machineRecordsByServerId[serverId]![rows[0]!.id]!;
            visits.mockClear();
            const current = ownRow();
            await publish([{ ...current, metadataVersion: current.metadataVersion + 1,
                metadata: { ...current.metadata!, displayName: 'Renamed' } }]);
            expect(visits.mock.calls.map(([, id]) => id)).toEqual([current.id]);
            expect(hook.getCurrent()[0]).toBe(initial);
            expect(hook.getCurrent()[1]).toBe(initial);

            visits.mockClear();
            const other = storage.getState().machineRecordsByServerId[foreign.serverId]![current.id]!;
            await publish([{ ...other, metadataVersion: other.metadataVersion + 1,
                metadata: { ...other.metadata!, displayName: 'Foreign rename' } }], foreign);
            await publish([createMachineFixture({ id: 'foreign-membership-join', activeAt: Date.now() })], foreign);
            expect(visits).not.toHaveBeenCalled();
            expect(hook.getCurrent()[0]).toBe(initial);

            const locked = ownRow();
            await publish([{ ...locked, metadataVersion: locked.metadataVersion + 1, metadata: null,
                availability: { kind: 'locked', reason: 'encryption_material_unavailable' } }]);
            const next = hook.getCurrent()[0]!;
            expect(next.onlineMachineIds).toBe(initial.onlineMachineIds);
            expect(next.selectableMachineIds).toHaveLength(399);
            expect(next.selectableMachineIds).not.toContain(locked.id);
            expect(next.counts).toEqual({ online: 400, offline: 0, unknown: 0 });
            expect(hook.getCurrent()[1]).toBe(next);

            const join = createMachineFixture({ id: 'own-membership-join', activeAt: Date.now() });
            await act(async () => publishMachineInventoryForTest(scope, [...rows.slice(1), ownRow(), join]));
            expect(hook.getCurrent()[0]!.selectableMachineIds).toContain(join.id);
            expect(hook.getCurrent()[0]!.counts.online).toBe(401);
            await publish([...rows.slice(1), ownRow()], scope, true);
            expect(hook.getCurrent()[0]!.selectableMachineIds).not.toContain(join.id);
            expect(hook.getCurrent()[0]!.counts.online).toBe(400);
        } finally { await hook.unmount(); visits.mockRestore(); }
    });

    it('updates only the changed summary and CLI update fact across 400 selected Machines', async () => {
        const scope = { serverId, accountId: 'account-a' };
        const foreign = { serverId: 'summary-other-home', accountId: 'account-b' };
        const rows = Array.from({ length: 400 }, (_, index) =>
            createMachineFixture({ id: `exact-summary-${index}`, activeAt: Date.now() }));
        const ids = rows.map(row => row.id);
        await publishMachineInventoryForTest(scope, rows);
        await publishMachineInventoryForTest(foreign, [rows[0]!]);
        const presence = await import('@/sync/domains/machines/reachability/machineReachability');
        const summaries = vi.spyOn(presence, 'resolveMachineReachability');
        const facts = vi.spyOn(presence, 'readMachineRequestReachabilityObservation');
        const hook = await renderHook(() => ({ summaries: useMachinePresenceSummaries(serverId, ids),
            updates: useMachineCliUpdateFacts(serverId) }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().updates.facts.filter(fact => fact.online)).toHaveLength(400));
            const initial = hook.getCurrent();
            summaries.mockClear(); facts.mockClear();
            const row = storage.getState().machineRecordsByServerId[serverId]![ids[0]!]!;
            await act(async () => storage.getState().applyMachines([{ ...row, metadataVersion: row.metadataVersion + 1,
                metadata: { ...row.metadata!, displayName: 'New name', happyCliVersion: '1.2.3' } }], false,
            { sourceServerId: serverId, sourceAccountId: scope.accountId }));
            expect(summaries.mock.calls.map(([, machine]) => machine.id)).toEqual([row.id]);
            expect(facts.mock.calls.map(([, id]) => id)).toEqual([row.id]);
            const next = hook.getCurrent();
            expect(next.summaries[0]!.name).toBe('New name');
            expect(next.summaries.slice(1).every((summary, index) => summary === initial.summaries[index + 1])).toBe(true);
            expect(next.updates.facts[0]!.happyCliVersion).toBe('1.2.3');
            expect(next.updates.facts.slice(1).every((fact, index) => fact === initial.updates.facts[index + 1])).toBe(true);

            summaries.mockClear(); facts.mockClear();
            const other = storage.getState().machineRecordsByServerId[foreign.serverId]![row.id]!;
            await act(async () => storage.getState().applyMachines([{ ...other, metadataVersion: other.metadataVersion + 1,
                metadata: { ...other.metadata!, displayName: 'Foreign rename' } }], false,
            { sourceServerId: foreign.serverId, sourceAccountId: foreign.accountId }));
            await act(async () => storage.getState().applyMachines([createMachineFixture({ id: 'foreign-summary-join' })], false,
                { sourceServerId: foreign.serverId, sourceAccountId: foreign.accountId }));
            expect(summaries).not.toHaveBeenCalled();
            expect(facts).not.toHaveBeenCalled();
            expect(hook.getCurrent()).toBe(next);
        } finally { await hook.unmount(); summaries.mockRestore(); facts.mockRestore(); }
    });

    it('observes only the requested Machine name/home and remains inert without a retained target', async () => {
        const previous = storage.getState();
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now(), metadata: {
            ...createMachineFixture().metadata!, displayName: 'Retained computer', homeDir: '/home/retained',
        } });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        let renders = 0;
        const hook = await renderHook((id: string | null) => {
            renders++;
            return useMachinePresenceSummary(serverId, id);
        }, { initialProps: null as string | null });
        try {
            const inactive = renders;
            await act(async () => storage.getState().applyMachines([createMachineFixture({ id: 'other' })], false, { sourceServerId: serverId }));
            expect(renders).toBe(inactive);
            expect(await hook.rerender('machine')).toMatchObject({ name: 'Retained computer', homeDir: '/home/retained' });
            const admitted = hook.getCurrent(), active = renders;
            await act(async () => storage.getState().applyMachines([createMachineFixture({ id: 'other', updatedAt: 2 })], false, { sourceServerId: serverId }));
            expect(renders).toBe(active);
            expect(hook.getCurrent()).toBe(admitted);
            await act(async () => storage.getState().applyMachines([{ ...machine, metadata: { ...machine.metadata!,
                displayName: 'Renamed retained computer', homeDir: '/home/renamed',
            } }], false, { sourceServerId: serverId }));
            expect(hook.getCurrent()).toMatchObject({ name: 'Renamed retained computer', homeDir: '/home/renamed' });
            expect(await hook.rerender(null)).toMatchObject({ name: null, homeDir: null });
        } finally {
            await hook.unmount();
            storage.setState(previous, true);
        }
    });
    it('publishes membership immediately from an already admitted exact Home Account lifetime', async () => {
        const previous = storage.getState();
        storage.getState().applyMachines([createMachineFixture({ id: 'machine', activeAt: Date.now() })], true,
            { sourceServerId: serverId });
        try {
            const owner = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
            await waitForHomeGovernance(() => expect(owner.getCurrent().binding).not.toBeNull());
            const lifetime = owner.getCurrent().binding!;
            const publications: ReturnType<typeof useMachinePresenceMembership>[] = [];
            const hook = await renderHook(() => {
                const membership = useMachinePresenceMembership(serverId, lifetime);
                publications.push(membership);
                return membership;
            });
            expect(publications[0]).toEqual({ onlineMachineIds: ['machine'], selectableMachineIds: ['machine'], unknownMachineIds: [], counts: { online: 1, offline: 0, unknown: 0 } });
            await hook.unmount();
            await owner.unmount();
        } finally { storage.setState(previous); }
    });

    it('keeps an explicitly missing, mismatched or retired supplied Account owner inert without routed fallback', async () => {
        const previous = storage.getState();
        await home.addHome({ name: 'Other Home', serverUrl: 'https://other-presence.example.test',
            serverIdentityId: 'srv_other_presence', accountId: 'account-b' });
        storage.getState().applyMachines([createMachineFixture({ id: 'machine', activeAt: Date.now() })], true,
            { sourceServerId: serverId });
        try {
            const owners = await renderHook(() => useServerCredentialAccountScopeBindings([serverId, 'srv_other_presence']));
            await waitForHomeGovernance(() => expect(owners.getCurrent().size).toBe(2));
            const lifetime = [...owners.getCurrent().values()].find(value => value.scope.accountId === 'account-a')!;
            const foreignLifetime = [...owners.getCurrent().values()].find(value => value.scope.accountId === 'account-b')!;
            expect(lifetime.isCurrent()).toBe(true);
            expect(foreignLifetime.isCurrent()).toBe(true);
            let supplied: ServerAccountScopeLifetime | null = null;
            const hook = await renderHook(() => useMachinePresenceMembership(serverId, supplied));
            expect(hook.getCurrent()).toEqual({ onlineMachineIds: [], selectableMachineIds: [], unknownMachineIds: ['machine'], counts: { online: 0, offline: 0, unknown: 1 } });
            supplied = lifetime;
            await hook.rerender();
            expect(hook.getCurrent().onlineMachineIds).toEqual(['machine']);
            supplied = foreignLifetime;
            await hook.rerender();
            expect(hook.getCurrent()).toEqual({ onlineMachineIds: [], selectableMachineIds: [], unknownMachineIds: ['machine'], counts: { online: 0, offline: 0, unknown: 1 } });
            supplied = lifetime;
            await hook.rerender();
            expect(hook.getCurrent().onlineMachineIds).toEqual(['machine']);
            await act(async () => { await home.switchAccount(serverId, 'account-c'); });
            expect(lifetime.isCurrent()).toBe(false);
            expect(hook.getCurrent()).toEqual({ onlineMachineIds: [], selectableMachineIds: [], unknownMachineIds: ['machine'], counts: { online: 0, offline: 0, unknown: 1 } });
            await hook.unmount();
            await owners.unmount();
        } finally { storage.setState(previous); }
    });

    it('keeps the captured presence snapshot until a source or the shared deadline clock advances', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const now = Date.now();
        vi.setSystemTime(now);
        const previous = storage.getState();
        const machine = createMachineFixture({ id: 'machine', activeAt: now });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        try {
            const hook = await renderHook(() => ({
                membership: useMachinePresenceMembership(serverId),
                summary: useMachinePresenceSummary(serverId, 'machine'),
            }));
            const captured = hook.getCurrent();
            expect(captured.membership.onlineMachineIds).toEqual(['machine']);
            expect(captured.summary.reachability).toBe('reachable');

            // A delayed renderer can cross a lease deadline between React's two
            // snapshot reads before the subscribed clock callback gets to run.
            vi.setSystemTime(now + 60_001);
            await hook.rerender();
            expect(hook.getCurrent().membership).toBe(captured.membership);
            expect(hook.getCurrent().summary).toBe(captured.summary);

            await act(async () => {
                vi.advanceTimersByTime(60_001);
            });
            expect(hook.getCurrent().membership.onlineMachineIds).toEqual([]);
            expect(hook.getCurrent().summary.reachability).toBe('unreachable');

            await act(async () => {
                storage.getState().applyMachines([{ ...machine, activeAt: Date.now() }], false, { sourceServerId: serverId });
            });
            expect(hook.getCurrent().membership.onlineMachineIds).toEqual(['machine']);
            expect(hook.getCurrent().summary.reachability).toBe('reachable');
            await hook.unmount();
        } finally { storage.setState(previous); }
    });
    it('keeps locked machines in presence inventory without admitting them to the selectable fleet', async () => {
        const previous = storage.getState();
        const machine = createMachineFixture({ id: 'locked-machine', active: true, activeAt: Date.now(),
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' } });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        try {
            const hook = await renderHook(() => useMachinePresenceMembership(serverId));
            expect(hook.getCurrent()).toEqual({ onlineMachineIds: ['locked-machine'], selectableMachineIds: [], unknownMachineIds: [], counts: { online: 1, offline: 0, unknown: 0 } });
            await hook.unmount();
        } finally { storage.setState(previous); }
    });
    it('reports a Machine as unknown, never offline, while its Home Account scope is still resolving', async () => {
        const previous = storage.getState();
        storage.getState().applyMachines([createMachineFixture({ id: 'machine', activeAt: Date.now() })], true,
            { sourceServerId: serverId });
        try {
            const publications: ReturnType<typeof useMachinePresenceMembership>[] = [];
            const hook = await renderHook(() => {
                const membership = useMachinePresenceMembership(serverId);
                publications.push(membership);
                return membership;
            });
            // The first render has no credential resolution yet: the Machine is undecided, so a consumer that
            // presents availability must not read it as offline.
            expect(publications[0]).toEqual({ onlineMachineIds: [], selectableMachineIds: [], unknownMachineIds: ['machine'], counts: { online: 0, offline: 0, unknown: 1 } });
            await waitForHomeGovernance(() => expect(hook.getCurrent().selectableMachineIds).toEqual(['machine']));
            expect(hook.getCurrent().unknownMachineIds).toEqual([]);
            await hook.unmount();
        } finally { storage.setState(previous); }
    });
    it('keeps app membership stable across presentation and heartbeat changes, but reacts to expiry and request recovery', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(Date.now());
        const previous = storage.getState();
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now() });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        try {
            let renders = 0;
            const hook = await renderHook(() => {
                renders += 1;
                return useMachinePresenceMembership(serverId);
            });
            const admitted = hook.getCurrent();
            const rendersAfterAdmission = renders;
            expect(admitted).toEqual({ onlineMachineIds: ['machine'], selectableMachineIds: ['machine'], unknownMachineIds: [], counts: { online: 1, offline: 0, unknown: 0 } });
            await act(async () => {
                vi.advanceTimersByTime(20_000);
                storage.getState().applyMachines([{ ...machine, activeAt: Date.now(), metadata: {
                    ...machine.metadata!, displayName: 'Renamed computer',
                } }], false, { sourceServerId: serverId });
            });
            expect(hook.getCurrent()).toBe(admitted);
            expect(renders).toBe(rendersAfterAdmission);
            await act(async () => { vi.advanceTimersByTime(40_001); });
            expect(hook.getCurrent()).toBe(admitted);
            expect(renders).toBe(rendersAfterAdmission);

            await act(async () => {
                recordMachineRequestFailed({ serverId, accountId: 'account-a', machineId: 'machine' });
            });
            expect(hook.getCurrent()).toEqual({ onlineMachineIds: [], selectableMachineIds: [], unknownMachineIds: [], counts: { online: 0, offline: 1, unknown: 0 } });
            await act(async () => { vi.advanceTimersByTime(20_000); });
            expect(hook.getCurrent()).toEqual({ onlineMachineIds: [], selectableMachineIds: [], unknownMachineIds: [], counts: { online: 0, offline: 1, unknown: 0 } });
            await act(async () => {
                storage.getState().applyMachines([{ ...machine, activeAt: Date.now() }], false, { sourceServerId: serverId });
            });
            expect(hook.getCurrent()).toEqual({ onlineMachineIds: [], selectableMachineIds: [], unknownMachineIds: [], counts: { online: 0, offline: 1, unknown: 0 } });
            await act(async () => {
                recordMachineRequestSucceeded({ serverId, accountId: 'account-a', machineId: 'machine' });
            });
            expect(hook.getCurrent()).toEqual({ onlineMachineIds: ['machine'], selectableMachineIds: ['machine'], unknownMachineIds: [], counts: { online: 1, offline: 0, unknown: 0 } });
            await act(async () => { storage.getState().applyMachines([], true, { sourceServerId: serverId }); });
            expect(hook.getCurrent()).toEqual({ onlineMachineIds: [], selectableMachineIds: [], unknownMachineIds: [], counts: { online: 0, offline: 0, unknown: 0 } });
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it('expires without another store notification and recovers on a heartbeat, while unknown is not offline', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(Date.now());
        const previous = storage.getState();
        const machine = createMachineFixture({ id: 'machine', activeAt: Date.now() });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        try {
            const hook = await renderHook(() => useMachinePresenceSummary(serverId, 'machine'));
            expect(hook.getCurrent().reachability).toBe('reachable');
            const admitted = hook.getCurrent();
            await act(async () => {
                vi.advanceTimersByTime(20_000);
                const heartbeat = { ...machine, activeAt: Date.now() };
                storage.getState().applyMachines([heartbeat], false, { sourceServerId: serverId });
            });
            expect(hook.getCurrent()).toBe(admitted);
            await act(async () => { vi.advanceTimersByTime(40_001); });
            expect(hook.getCurrent().reachability).toBe('reachable');
            await act(async () => { vi.advanceTimersByTime(20_000); });
            expect(hook.getCurrent().reachability).toBe('unreachable');
            const refreshed = { ...machine, activeAt: Date.now() };
            await act(async () => { storage.getState().applyMachines([refreshed], false, { sourceServerId: serverId }); });
            expect(hook.getCurrent().reachability).toBe('reachable');
            await act(async () => { storage.getState().applyMachines([], true, { sourceServerId: serverId }); });
            expect(hook.getCurrent().reachability).toBe('unknown');
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it('keeps a present machine unreachable after a heartbeat until a request succeeds', async () => {
        const now = Date.now();
        const previous = storage.getState();
        const machine = createMachineFixture({ id: 'machine', activeAt: now });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });
        try {
            const hook = await renderHook(() => useMachinePresenceSummary(serverId, 'machine'));
            expect(hook.getCurrent().reachability).toBe('reachable');

            await act(async () => {
                recordMachineRequestFailed({ serverId, accountId: 'account-a', machineId: 'machine', observedAtMs: now + 1 });
            });

            expect(hook.getCurrent().reachability).toBe('unreachable');

            await act(async () => {
                const heartbeat = { ...machine, activeAt: now + 2 };
                storage.getState().applyMachines([heartbeat], false, { sourceServerId: serverId });
            });
            expect(hook.getCurrent().reachability).toBe('unreachable');

            await act(async () => {
                recordMachineRequestSucceeded({ serverId, accountId: 'account-a', machineId: 'machine', observedAtMs: now + 3 });
            });
            expect(hook.getCurrent().reachability).toBe('reachable');
            await hook.unmount();
        } finally {
            storage.setState(previous);
        }
    });
});
