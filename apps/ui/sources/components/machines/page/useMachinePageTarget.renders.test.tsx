import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { standardCleanup } from '@/dev/testkit';
import { getStorage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { getMachineSentenceName, resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { observeMachinePresenceForTest } from '@/dev/testkit/harness/machinePresence';
import { ManagedOpaquePresetReadV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: { id: 'page-machine' },
}).module);

const { useMachinePageTarget } = await import('./useMachinePageTarget');

afterEach(() => standardCleanup());

it('keeps the enrolled Machine name when its admitted managed record stays opaque', async () => {
    const read = ManagedOpaquePresetReadV1Schema.parse({ machine: {
        id: 'opaque-created', homeId: 'srv_page_opaque', custodianAccountId: 'owner', enrolledMachineId: 'page-machine',
        preset: { id: 'sealed-preset', revision: 1, contentEncryptionMode: 'e2ee' },
        allocation: 'bound', creationState: 'active', desired: 'delete', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        observation: { observedAt: 1, availability: 'present', power: 'stopped' },
        cleanup: { disposition: 'pending', reason: 'cleanup_pending' },
    }, presetContent: { content: { t: 'encrypted', c: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==' }, recipientEnvelope: null } });
    const store = getStorage();
    const previous = store.getState();
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://page-opaque.test',
        serverIdentityId: read.machine.homeId, accountId: 'owner' }],
        route: request => request.path === '/v1/machines/managed/actions/list' ? Response.json({ machines: [read] }) : undefined });
    const serverId = homes.homes.a!.id;
    const page = createMachineFixture({ id: 'page-machine',
        managedMachineRef: { homeId: read.machine.homeId, managedId: read.machine.id },
        metadata: { ...createMachineFixture().metadata!, displayName: 'Retained box' } });
    store.getState().applyMachines([page], true, { sourceServerId: serverId });
    const hook = await renderHook(useMachinePageTarget);
    try {
        await waitForHomeGovernance(() => expect(homes.requests.some(request => request.path === '/v1/machines/managed/actions/list')).toBe(true));
        expect(hook.getCurrent().machineName).toBe(resolveMachineDisplayNames([page]).get(page.id));
        expect(hook.getCurrent().machineSentenceName).toBe(getMachineSentenceName(page));
    } finally { await hook.unmount(); await homes.dispose(); store.setState(previous); }
});

it('skips read-batch on open for a hydrated Machine by default and pulls lastSeenAtOnOpen only when requested', async () => {
    const store = getStorage();
    const previous = store.getState();
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://page-last-seen.test', accountId: 'owner' }],
        route: request => request.path === '/v1/machines/read-batch'
            ? createMachineReadBatchResponseFixture(request.body, id => createPlainMachineRowFixture({ id, accountId: 'owner', machine: createMachineFixture({ id, activeAt: 42_000 }) }))
            : undefined });
    const serverId = homes.homes.a!.id;
    const machine = createMachineFixture({ id: 'page-machine', active: true, activeAt: 1_000 });
    store.getState().applyMachines([machine], true, { sourceServerId: serverId });
    const readBatches = () => homes.requests.filter(request => request.path === '/v1/machines/read-batch');

    try {
        const defaultPage = await renderHook(() => useMachinePageTarget('facts'));
        const defaultSubPage = await renderHook(() => useMachinePageTarget('full'));
        try {
            await act(async () => { await Promise.resolve(); await Promise.resolve(); });
            expect(readBatches()).toHaveLength(0);
        } finally {
            await defaultPage.unmount();
            await defaultSubPage.unmount();
        }

        const detailsPage = await renderHook(() => useMachinePageTarget('full', { captureLastSeenOnOpen: true }));
        try {
            await waitForHomeGovernance(() => expect(readBatches()).toHaveLength(1));
            expect(detailsPage.getCurrent()).toMatchObject({ lastSeenAtOnOpen: 42_000 });
            await act(async () => store.getState().applyMachineActivityUpdates([{ id: machine.id, active: false, activeAt: 90_000 }], { sourceServerId: serverId }));
            expect(detailsPage.getCurrent()).toMatchObject({ lastSeenAtOnOpen: 42_000 });
            expect(readBatches()).toHaveLength(1);
        } finally { await detailsPage.unmount(); }
    } finally { await homes.dispose(); store.setState(previous); }
});

it('hydrates an omitted offline Machine with a single read-batch request instead of two', async () => {
    const store = getStorage();
    const previous = store.getState();
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://page-omitted.test', accountId: 'owner' }],
        route: request => request.path === '/v1/machines/read-batch'
            ? createMachineReadBatchResponseFixture(request.body, id => createPlainMachineRowFixture({ id, accountId: 'owner', machine: createMachineFixture({ id, active: false, activeAt: 42_000 }) }))
            : undefined });
    const serverId = homes.homes.a!.id;
    const omitted = { ...createMachineFixture({ id: 'page-machine', active: false, activeAt: 1_000 }), offlineDaemonStateOmitted: true as const };
    store.getState().applyMachines([omitted], true, { sourceServerId: serverId });
    const readBatches = () => homes.requests.filter(request => request.path === '/v1/machines/read-batch');
    const hook = await renderHook(() => useMachinePageTarget('facts'));
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent().isHydratingMachine).toBe(false));
        await waitForHomeGovernance(() => expect(readBatches().length).toBeGreaterThanOrEqual(1));
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(readBatches()).toHaveLength(1);
    } finally { await hook.unmount(); await homes.dispose(); store.setState(previous); }
});

it('defers a hidden Machine page read until the retained destination opens again', async () => {
    const store = getStorage();
    const previous = store.getState();
    const machine = createMachineFixture({ id: 'page-machine', active: true, activeAt: 1_000 });
    const current = { ...machine, active: false, activeAt: 42_000, daemonStateVersion: 2,
        daemonState: { status: 'stopped' } };
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://page-retained.test', accountId: 'owner' }],
        route: request => request.path === '/v1/machines/read-batch'
            ? createMachineReadBatchResponseFixture(request.body, id => createPlainMachineRowFixture({ id, accountId: 'owner', machine: current }))
            : undefined });
    const serverId = homes.homes.a!.id;
    const applyRow = (row: Machine) => store.getState().applyMachines([row], true, { sourceServerId: serverId });
    applyRow(machine);
    const readBatches = () => homes.requests.filter(request => request.path === '/v1/machines/read-batch');
    let visible = true;
    function Destination({ children }: React.PropsWithChildren) {
        return <DestinationInstanceContext.Provider value={{
            tabId: 'machine-page-tab', ref: { kind: 'machine', params: { id: machine.id } },
            pathname: `/machines/${machine.id}`, focused: visible, visible, isFocused: () => visible,
        }}>{children}</DestinationInstanceContext.Provider>;
    }
    const hook = await renderHook(() => useMachinePageTarget('facts'), {
        wrapper: Destination, flushOptions: { cycles: 40 },
    });
    try {
        expect(hook.getCurrent().machine?.id).toBe(machine.id);
        expect(readBatches()).toHaveLength(0);
        visible = false;
        await hook.rerender();
        await act(async () => applyRow({ ...current, activeAt: 1_000, daemonState: null, offlineDaemonStateOmitted: true }));
        await hook.rerender();
        const hiddenReads = readBatches().length;

        visible = true;
        await hook.rerender();
        await waitForHomeGovernance(() => expect(hook.getCurrent().machine?.offlineDaemonStateOmitted).toBeUndefined());
        expect(hook.getCurrent().lastSeenAtOnOpen).toBe(42_000);
        expect({ hidden: hiddenReads, onReturn: readBatches().length - hiddenReads }).toEqual({ hidden: 0, onReturn: 1 });
    } finally { await hook.unmount(); await homes.dispose(); store.setState(previous); }
});

it('stops loading when a Machine that was open disappears, so the page can say it is gone', async () => {
    const store = getStorage();
    const previous = store.getState();
    const serverId = getActiveServerSnapshot().serverId;
    const machine = createMachineFixture({ id: 'page-machine', active: true, activeAt: Date.now() });
    store.getState().applyMachines([machine], true, { sourceServerId: serverId });
    const hook = await renderHook(useMachinePageTarget);
    try {
        expect(hook.getCurrent().machine?.id).toBe('page-machine');
        await act(async () => store.getState().applyMachines([], true, { sourceServerId: serverId }));
        expect(hook.getCurrent().machine).toBeFalsy();
        await waitForHomeGovernance(() => expect(hook.getCurrent().isHydratingMachine).toBe(false));
    } finally {
        await hook.unmount();
        store.setState(previous);
    }
});

it('keeps the page shell quiet when its Machine presence changes', async () => {
    const homes = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://page-presence.test', serverIdentityId: 'srv_page_presence', accountId: 'owner' }], route: () => undefined });
    const serverId = homes.homes.a!.id;
    const store = getStorage();
    const previous = store.getState();
    const machine = createMachineFixture({ id: 'page-machine', active: true, activeAt: Date.now(), presenceProtocolVersion: 1 });
    store.getState().applyMachines([machine], true, { sourceServerId: serverId });
    observeMachinePresenceForTest({ serverId, accountId: 'owner' }, [machine.id]);
    let renders = 0;
    const hook = await renderHook(() => { renders++; return useMachinePageTarget(); });
    try {
        const target = hook.getCurrent();
        const before = renders;
        await act(async () => publishMachineActivity(target.machine!, { active: false, activeAt: machine.activeAt }, []));
        expect(renders - before).toBe(0);
        expect(hook.getCurrent()).toBe(target);
    } finally {
        await hook.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});

// The Machine page's target names one Machine. Another Machine's daemon publications (live resource
// summaries advance `daemonStateVersion` every sample) are not facts of this page and must not redraw it.
it('keeps the page target quiet for other Machines and redraws once for its own name change', async () => {
    const store = getStorage();
    const previous = store.getState();
    const serverId = getActiveServerSnapshot().serverId;
    const page = createMachineFixture({ id: 'page-machine', active: true, activeAt: Date.now() });
    const other = createMachineFixture({ id: 'other-machine', active: true, activeAt: Date.now(),
        metadata: { ...createMachineFixture().metadata!, displayName: 'Other box' } });
    store.getState().applyMachines([page, other], true, { sourceServerId: serverId });
    let renders = 0;
    const hook = await renderHook(() => { renders += 1; return useMachinePageTarget(); });
    try {
        expect(hook.getCurrent().machine?.id).toBe('page-machine');
        const first = hook.getCurrent();
        renders = 0;
        let otherNow: Machine = other;
        for (let sample = 1; sample <= 3; sample++) {
            otherNow = { ...otherNow, daemonStateVersion: (otherNow.daemonStateVersion ?? 0) + 1,
                daemonState: { ...(otherNow.daemonState ?? {}), resources: { v: 1, sampledAt: sample } } as Machine['daemonState'] };
            await act(async () => store.getState().applyMachines([otherNow], false, { sourceServerId: serverId }));
        }
        expect(renders).toBe(0);
        expect(hook.getCurrent()).toBe(first);
        await act(async () => store.getState().applyMachines([{ ...page, metadataVersion: page.metadataVersion + 1,
            metadata: { ...page.metadata!, displayName: 'Renamed box' } }], false, { sourceServerId: serverId }));
        expect(renders).toBe(1);
        expect(hook.getCurrent().machineName).toBe('Renamed box');
    } finally {
        await hook.unmount();
        store.setState(previous);
    }
});

it('skips page naming and Home membership scans for local and foreign content at 400 rows', async () => {
    const store = getStorage();
    const previous = store.getState();
    const serverId = getActiveServerSnapshot().serverId;
    const foreignId = 'foreign-page-inventory';
    const rows = Array.from({ length: 400 }, (_, index) => {
        const id = index === 399 ? 'page-machine' : `page-peer-${index}`;
        return createMachineFixture({ id, metadata: { ...createMachineFixture().metadata!, displayName: id } });
    });
    const push = (machines: Machine[], home: string, replace: boolean) => {
        store.getState().applyMachines(machines, replace, { sourceServerId: home });
    };
    push(rows, serverId, true);
    store.getState().markMachineListSettled(serverId);
    push([rows[399]!], foreignId, true);
    store.getState().markMachineListSettled(foreignId);
    const names = await import('@/utils/sessions/machineDisplayNames');
    const naming = vi.spyOn(names, 'resolveMachineDisplayNames');
    const visibility = await import('@/sync/domains/machines/identity/filterVisibleMachines');
    const original = visibility.isMachineVisibleForSelection;
    let routeVisits = 0;
    const visible = vi.spyOn(visibility, 'isMachineVisibleForSelection').mockImplementation(machine => {
        if (new Error().stack?.includes('useMachinePageTarget.ts')) routeVisits += 1;
        return original(machine);
    });
    const hook = await renderHook(useMachinePageTarget);
    try {
        expect(hook.getCurrent().machineName).toBe('page-machine');
        expect(hook.getCurrent().serverId).toBe(serverId);
        routeVisits = 0;
        naming.mockClear();
        const replaceMetadata = (home: string, id: string, data: Partial<NonNullable<Machine['metadata']>>) => {
            const row = store.getState().machineRecordsByServerId[home]![id]!;
            push([{ ...row, metadataVersion: row.metadataVersion + 1, metadata: { ...row.metadata!, ...data } }], home, false);
        };
        await act(async () => replaceMetadata(serverId, 'page-peer-0', { homeDir: '/new-unrelated-path' }));
        expect(naming).not.toHaveBeenCalled();
        expect(routeVisits).toBe(0);
        await act(async () => replaceMetadata(foreignId, 'page-machine', { displayName: 'Foreign rename' }));
        expect(naming).not.toHaveBeenCalled();
        expect(routeVisits).toBe(0);
        expect(hook.getCurrent().machineName).toBe('page-machine');
        await act(async () => replaceMetadata(serverId, 'page-peer-0', { displayName: 'page-machine' }));
        expect(hook.getCurrent().machineName).not.toBe('page-machine');
        expect(hook.getCurrent().serverId).toBe(serverId);
    } finally { naming.mockRestore(); visible.mockRestore(); await hook.unmount(); store.setState(previous); }
});

it('joins the admitted managed name for page titles and sentences, including same-name peers and pushed renames', async () => {
    const store = getStorage();
    const previous = store.getState();
    let managed = ManagedMachineFullV1Schema.parse({ id: 'created', homeId: 'srv_page_names', custodianAccountId: 'owner', enrolledMachineId: 'page-machine',
        launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Build box', choices: {} },
        resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'native' } },
        allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        observation: { observedAt: 1, availability: 'present', power: 'running', storage: 'retained' },
    });
    const homes = await serveAccountHomes({ homes: [
        { key: 'a', serverUrl: 'https://page-names.test', serverIdentityId: managed.homeId, accountId: 'owner' },
    ], route: request => request.path === '/v1/machines/managed/actions/list' ? Response.json({ machines: [managed] }) : undefined });
    const serverId = homes.homes.a!.id;
    const page = createMachineFixture({ id: 'page-machine', active: true, activeAt: Date.now(),
        managedMachineRef: { homeId: managed.homeId, managedId: managed.id },
        metadata: { ...createMachineFixture().metadata!, displayName: '', host: 'lima-happier-generated-provider-host' } });
    const other = createMachineFixture({ id: 'other-machine', metadata: { ...page.metadata!, displayName: 'Build box', host: 'other-host' } });
    store.getState().applyMachines([page, other], true, { sourceServerId: serverId });
    const hook = await renderHook(useMachinePageTarget);
    try {
        const named = { ...page, managedName: managed.launch.name };
        const expected = resolveMachineDisplayNames([named, other]).get(page.id);
        await waitForHomeGovernance(() => expect(hook.getCurrent().machineName).toBe(expected));
        expect(hook.getCurrent().machineName).not.toContain('lima-happier');
        expect(hook.getCurrent().machineSentenceName).toBe(getMachineSentenceName(named, expected));
        managed = { ...managed, launch: { ...managed.launch, name: 'Renamed build box' } };
        await act(async () => publishHomeAccountChange(serverId));
        await waitForHomeGovernance(() => expect(hook.getCurrent().machineName).toBe('Renamed build box'));
        expect(hook.getCurrent().machineSentenceName).toBe('Renamed build box');
    } finally {
        await hook.unmount();
        await homes.dispose();
        store.setState(previous);
    }
});
