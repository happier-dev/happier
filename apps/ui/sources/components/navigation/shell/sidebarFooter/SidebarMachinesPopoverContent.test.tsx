import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';
import type { ManagedMachineFullV1, ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { createDeferred, createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { ActivityAttentionSource } from '@/activity/source/activityAttentionSourceTypes';
import type { ActiveSelectionMachineGroup } from '@/components/settings/machines/hooks/useActiveSelectionMachineGroups';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { checkCollectionFilterValue, readCollectionFilterProperty, removeCollectionFilterCondition } from '@/dev/testkit/harness/collectionFilterDriver';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const { Modal } = await import('@/modal');
const { machineResourceStore } = await import('@/sync/domains/machines/resources/machineResourceStore');
const { storage } = await import('@/sync/domains/state/storageStore');
const resourceRpc = vi.hoisted(() => vi.fn());
const appVisibility = vi.hoisted(() => ({ emit: (_state: 'active' | 'background') => {} }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: resourceRpc }));
vi.mock('react-native', async () => {
    const { createReactNativeAppStateEmitter, createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const emitter = createReactNativeAppStateEmitter('active');
    appVisibility.emit = emitter.emit;
    return createReactNativeWebMock({ AppState: emitter.appState });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOME = 'srv_popover_demand';
// The signed-in Account the Home's machines are reached through: reachability is unknown without it.
const SCOPE = { serverId: HOME, accountId: 'account-a' };
const routerPush = vi.hoisted(() => vi.fn());
const addPathDemand = vi.hoisted(() => vi.fn(() => [{ id: 'thisComputer', runs: 'task' }, { id: 'anotherComputer', runs: 'command' }]));
const activityBoundary = vi.hoisted(() => ({ real: false }));
const state = vi.hoisted(() => ({
    groups: [] as ActiveSelectionMachineGroup[],
    managed: {} as Record<string, readonly ManagedMachineV1[]>,
    pools: [] as MachinePoolViewV1[],
    source: null as unknown,
}));

// Boundaries only: navigation, the local daemon's status (which machine is this computer), the
// network-backed machine/pool inventories, and the store adapter that feeds Activity. The
// collection model, the Activity classifier and the working-count projection stay real.
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: routerPush, navigate: routerPush } }).module;
});
vi.mock('@/text', async (importOriginal) => {
    const real = await importOriginal<typeof import('@/text')>();
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => {
        // The real catalog's contract: a parameterized entry called without its params throws in production.
        if (!params && typeof real.getTranslationValue(key) === 'function') (real.t as (key: string) => string)(key);
        return params && 'count' in params ? `${key}:${params.count}${'total' in params ? `/${params.total}` : ''}`
            : params && 'team' in params ? `${key}:${params.team}` : key;
    } });
});
vi.mock('@/components/settings/machines/machinesSettingsViewModel', () => ({
    useMachinesSettingsViewModel: () => ({
        activeServerId: HOME, isLoadingMachines: false, showMachinesGroupedByServer: false,
        visibleMachineGroups: state.groups, visibleServerIds: state.groups.map(group => group.serverId), managedByServerId: state.managed,
    }),
}));
vi.mock('@/sync/engine/machines/useMachinePoolProjections', () => ({
    useMachinePoolProjections: (groups: ReadonlyArray<{ serverId: string }>) => groups.map(group => ({
        serverId: group.serverId, accountId: 'account-a', featureStatus: 'enabled', featureEnabled: true,
        pools: state.pools, status: 'idle', ready: true,
    })),
}));
vi.mock('@/components/machines/add/useMachineAddPaths', () => ({
    useMachineAddPaths: addPathDemand,
    useThisComputerMachineId: () => 'mine',
}));
vi.mock('@/activity/source/useActivityAttentionSource', async (importOriginal) => {
    const real = await importOriginal<typeof import('@/activity/source/useActivityAttentionSource')>();
    return { ...real, useActivityAttentionSummarySource: () => activityBoundary.real
        ? real.useActivityAttentionSummarySource() : state.source };
});
vi.mock('@/auth/context/AuthContext', () => ({ useAuth: () => ({ refreshFromActiveServer: async () => {} }) }));

function machine(id: string, overrides: Partial<Machine> = {}): Machine {
    const fixture = createMachineFixture({ id, active: true, activeAt: Date.now() });
    return { ...fixture, metadata: { ...fixture.metadata!, displayName: id, platform: 'linux' }, ...overrides };
}

function workingOn(id: string, machineId: string): Session {
    return createSessionFixture({
        id, serverId: HOME, seq: 2, lastViewedSessionSeq: 2, active: true, presence: 'online', thinking: true,
        thinkingAt: Date.now(), updatedAt: 30, metadata: { ...createSessionFixture().metadata!, machineId },
    });
}

function source(sessions: readonly Session[]): ActivityAttentionSource {
    return {
        isDataReady: true,
        sessionsById: Object.fromEntries(sessions.map(session => [session.id, session])),
        sessionListRowsByServerId: { [HOME]: Object.fromEntries(sessions.map(session => [session.id, buildSessionListRenderableFromSession(session)])) },
        ordinarySessionListMembershipByServerId: { [HOME]: sessions.map(session => session.id) },
        sessionListIndexByServerId: { [HOME]: sessions.map(session => ({ type: 'session' as const, sessionId: session.id, serverId: HOME, serverName: 'Home A' })) },
        concurrentSessionListCacheByServerId: {},
    } as ActivityAttentionSource;
}

const pending: ManagedMachineFullV1 = {
    id: 'pending', homeId: 'home', custodianAccountId: 'owner',
    launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'build-box', choices: {} },
    controller: { machineId: 'controller', installationId: 'installation' }, allocation: 'bound', creationState: 'active',
    resource: { contributionRef: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, value: { nativeId: 'resource' } },
    desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
};

const pool: MachinePoolViewV1 = {
    pool: { id: '00000000-0000-4000-8000-000000000001', name: 'Builders', description: null, revision: 1, createdAt: 1, updatedAt: 1,
        members: [{ machineId: 'mine', priorityTier: 0, enabled: true, state: 'connected' }] },
    availability: { state: 'known', connectedCount: 1, enabledCount: 1 },
};

const fleet = () => [
    machine('mine'),
    machine('edge', { active: false, activeAt: 1 }),
    machine('shared', { isShared: true, access: { custodian: { accountId: 'alice', displayName: 'Alice' },
        role: 'use', resourceMode: 'plain', accessState: 'ready' } as Machine['access'] }),
];

async function renderPopover(options?: Parameters<typeof renderScreen>[1], onCommit?: () => void) {
    // The inventory fixture feeds both its group projection and the canonical
    // Machine owner. Attention reads current rows there, not retained mock rows.
    for (const group of state.groups) {
        if (group.accountScope) await publishMachineInventoryForTest(group.accountScope, group.machines);
        // The view-model boundary retains these original rows separately from
        // storage's hydrated projections, so admit their same live arrival too.
        publishMachineActivityForTest(group.machines);
    }
    const { SidebarMachinesPopoverContent } = await import('./SidebarMachinesPopoverContent');
    const content = <SidebarMachinesPopoverContent close={() => {}} maxHeight={520} />;
    return renderScreen(onCommit ? <React.Profiler id="machines-popover" onRender={onCommit}>{content}</React.Profiler> : content, options);
}

it.each([false, true])('keeps needs-you machines in the open popover demand and releases on background/close (mixed=%s)', async mixed => {
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://popover-demand.test', serverIdentityId: HOME });
    const urgent = machine('urgent', { daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
        host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'needs_you', reasons: [
            { kind: 'memory_pressure', key: 'memory', level: 'needs_you', since: 1, metric: 'memory', pressure: 'critical', swapping: false },
        ] } } } });
    const calm = machine('calm', { daemonState: { resources: { ...urgent.daemonState!.resources, attention: { level: 'calm', reasons: [] } } } });
    const machines = mixed ? [urgent, calm] : [urgent];
    state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines }];
    state.source = source([]); state.managed = {}; state.pools = [];
    storage.setState({ machineListByServerId: { [HOME]: machines }, machineListStatusByServerId: { [HOME]: 'idle' } });
    // A live demand opens the machine's pushed Vitals stream (its source admission), or the legacy watch where a
    // daemon has no stream; either one is held while the popover is open and released on background or close.
    const live: Array<Readonly<{ machineId: string; signal: AbortSignal }>> = [];
    resourceRpc.mockImplementation(async ({ method, signal, machineId }: { method: string; signal?: AbortSignal; machineId: string }) => {
        if (method === RPC_METHODS.DAEMON_VITALS_WATCH || method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT) {
            if (signal) live.push({ machineId, signal });
            return new Promise((_resolve, reject) => {
                const abort = () => reject(new DOMException('Aborted', 'AbortError'));
                if (signal?.aborted) abort();
                else signal?.addEventListener('abort', abort, { once: true });
            });
        }
        return { state: 'reporting', sample: { v: 1, sampledAt: Date.now(), intervalMs: 15_000,
            cpu: { reported: false, reason: 'unavailable' }, memory: { reported: false, reason: 'unavailable' },
            disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: { level: 'calm', reasons: [] } };
    });
    try {
        // The native/DOM geometry boundary places these two meters inside the physical scroller.
        const rect = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 100 }) };
        const screen = await renderPopover({ createNodeMock: () => ({ ...rect, getInnerViewRef: () => rect }) });
        await vi.waitFor(() => {
            expect([...new Set(live.map(entry => entry.machineId))].sort()).toEqual(machines.map(row => row.id).sort());
        });
        await act(async () => appVisibility.emit('background'));
        expect(live.every(entry => entry.signal.aborted)).toBe(true);
        await act(async () => appVisibility.emit('active'));
        await screen.unmount();
        expect(live.every(entry => entry.signal.aborted)).toBe(true);
    } finally {
        machineResourceStore.reset(); resourceRpc.mockReset(); await connection.dispose();
    }
});

/** The field a test types into: the component instance under that test id that takes text. */
function typing(screen: Awaited<ReturnType<typeof renderPopover>>, testID: string): (text: string) => void {
    return screen.findAll(node => node.props?.testID === testID && typeof node.props?.onChangeText === 'function')[0]!.props.onChangeText;
}

async function labels(screen: Awaited<ReturnType<typeof renderPopover>>) {
    const { CollectionListGroupLabel } = await import('@/components/ui/lists/collection/CollectionList');
    return screen.findAllByType(CollectionListGroupLabel).map(node => node.props.title);
}

describe('SidebarMachinesPopoverContent', () => {
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
    beforeEach(async () => {
        connection = await restoreServerAccountForTest({ serverUrl: 'https://popover-content.test', serverIdentityId: HOME });
        routerPush.mockClear();
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: fleet() }];
        state.managed = { [HOME]: [pending] };
        state.pools = [pool];
        state.source = source([workingOn('s1', 'mine'), workingOn('s2', 'mine'), workingOn('s3', 'shared')]);
    });
    afterEach(async () => {
        standardCleanup();
        machineResourceStore.reset(); resourceRpc.mockReset();
        await connection.dispose();
    });

    it('counts work only on machines in the unsearched roster', async () => {
        const sessions = [workingOn('other-work', 'other-machine')];
        state.source = source(sessions);
        state.managed = {}; state.pools = [];
        state.groups = [{ serverId: HOME, accountScope: SCOPE, serverName: 'Home A', status: 'idle', machines: [machine('mine')] }];
        await act(async () => {
            storage.setState({ isDataReady: true });
            storage.getState().applyServerScopedSessionListRows(HOME, sessions.map(session => buildSessionListRenderableFromSession(session)),
                { source: 'ordinary', mode: 'append' });
        });
        const screen = await renderPopover();
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.mine`)).not.toBeNull();
        expect(screen.findByTestId('sidebar-machines-working')).toBeNull();
        await screen.unmount();
        state.groups = [{ ...state.groups[0]!, machines: [machine('mine'), machine('other-machine')] }];
        const both = await renderPopover();
        expect(both.findByTestId('sidebar-machines-working')?.props.children).toBe('machineDetailPage.work.working:1');
    });

    it('uses batched presence for rows and commits nothing on an unchanged presence tick', async () => {
        state.managed = {};
        state.pools = [];
        state.source = source([]);
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle',
            machines: [machine('one'), machine('two'), machine('three')] }];
        const collection = await import('@/components/settings/machines/collection/useMachineCollection');
        // Call-through observation of subscription demand: rows consume the batch's result instead of mounting singleton readers.
        const singleRowPresence = vi.spyOn(collection, 'useMachineCollectionRowPresence');
        const commits = vi.fn();
        try {
            const screen = await renderPopover(undefined, commits);
            expect(screen.findByTestId(`sidebar-machines-row.${HOME}.one`)).not.toBeNull();
            expect(singleRowPresence).not.toHaveBeenCalled();
            commits.mockClear();
            await act(async () => publishMachineActivityForTest(state.groups[0]!.machines,
                { active: true, activeAt: Date.now() + 1 }));
            expect(commits).not.toHaveBeenCalled();
            await act(async () => publishMachineActivityForTest([state.groups[0]!.machines[0]!],
                { active: false, activeAt: 1 }));
            expect(screen.findByTestId(`sidebar-machines-row.${HOME}.one`)).toBeNull();
            expect(screen.findByTestId('sidebar-machines-offline')).not.toBeNull();
        } finally { singleRowPresence.mockRestore(); }
    });

    it('projects fleet presence once per body render, including activity arrivals', async () => {
        const collection = await import('@/components/settings/machines/collection/useMachineCollection');
        const body = vi.spyOn(collection, 'useMachineCollection');
        const projection = vi.spyOn(collection, 'useMachineCollectionPresenceRows');
        try {
            state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle',
                machines: Array.from({ length: 40 }, (_, index) => machine(`presence-${index}`)) }];
            state.managed = {}; state.pools = []; state.source = source([]);
            await renderPopover();
            expect(body.mock.calls.length).toBeGreaterThan(0);
            expect(projection).toHaveBeenCalledTimes(body.mock.calls.length);
            body.mockClear(); projection.mockClear();
            await act(async () => publishMachineActivityForTest([state.groups[0]!.machines[0]!], { active: false, activeAt: 1 }));
            expect(body.mock.calls.length).toBeGreaterThan(0);
            expect(projection).toHaveBeenCalledTimes(body.mock.calls.length);
        } finally { body.mockRestore(); projection.mockRestore(); }
    });

    it('builds zero condition facts per plain-search keystroke for online and offline candidates', async () => {
        const adapter = await import('@/components/settings/machines/collection/machineColumnAdapter');
        const facts = vi.spyOn(adapter, 'machineColumnFacts');
        try {
            state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle',
                machines: Array.from({ length: 40 }, (_, index) => machine(`search-${index}`, index < 30 ? {} : { active: false, activeAt: 1 })) }];
            state.managed = {}; state.pools = []; state.source = source([]);
            const screen = await renderPopover();
            await screen.pressByTestIdAsync('sidebar-machines-search');
            facts.mockClear();
            for (const query of ['s', 'se', 'search-3']) {
                await act(async () => typing(screen, 'sidebar-machines-search-header')(query));
                expect(facts).toHaveBeenCalledTimes(0);
            }
            expect(screen.findByTestId(`sidebar-machines-row.${HOME}.search-3`)).toBeTruthy();
            expect(screen.findByTestId('sidebar-machines-search-offline')).toBeTruthy();
            await checkCollectionFilterValue(screen.root, 'sidebar-machines-filter-open', 'status', 'offline');
            expect(facts.mock.calls.length).toBeGreaterThan(0);
            expect(screen.findByTestId(`sidebar-machines-row.${HOME}.search-3`)).toBeNull();
            expect(screen.findByTestId(`sidebar-machines-row.${HOME}.search-30`)).toBeTruthy();
        } finally { facts.mockRestore(); }
    });

    it('does zero retained-query title matches while the offline fold is collapsed', async () => {
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle',
            machines: Array.from({ length: 40 }, (_, index) => machine(`fold-${index}`, { active: false, activeAt: 1 + index })) }];
        state.managed = {}; state.pools = []; state.source = source([]);
        const screen = await renderPopover();
        await screen.pressByTestIdAsync('sidebar-machines-offline.toggle');
        await act(async () => typing(screen, 'sidebar-machines-offline.search')('fold-3'));
        const lowercase = vi.spyOn(String.prototype, 'toLocaleLowerCase');
        const titleMatches = () => lowercase.mock.contexts.filter(value => String(value).startsWith('fold-') && String(value) !== 'fold-3').length;
        try {
            await screen.pressByTestIdAsync('sidebar-machines-offline.toggle');
            expect(titleMatches()).toBe(0);
            lowercase.mockClear();
            await act(async () => publishMachineActivityForTest([state.groups[0]!.machines[0]!], { active: false, activeAt: 100 }));
            expect(titleMatches()).toBe(0);
            await screen.pressByTestIdAsync('sidebar-machines-offline.toggle');
            expect(titleMatches()).toBeGreaterThan(0);
            expect(screen.findByTestId('sidebar-machines-offline.search')?.props.value).toBe('fold-3');
            expect(screen.findByTestId(`sidebar-machines-offline.row.machine:${HOME}:fold-39`)).toBeTruthy();
            expect(screen.findByTestId(`sidebar-machines-offline.row.machine:${HOME}:fold-0`)).toBeNull();
        } finally { lowercase.mockRestore(); }
    });

    it('keeps an open filtered offline preview on a detail-only attention receipt', async () => {
        const now = Date.now();
        const offline = Array.from({ length: 360 }, (_, index) =>
            machine(`offline-${index}`, { active: false, activeAt: now - 60_000 - index }));
        const online = { ...attentionFleet()[0]!, presenceProtocolVersion: 1 as const };
        const group = { serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle' as const, machines: [online, ...offline] };
        state.groups = [group];
        state.managed = {}; state.pools = []; state.source = source([]);
        const screen = await renderPopover();
        const toggle = () => screen.findByTestId('sidebar-machines-offline.toggle')!;
        const query = 'sidebar-machines-offline.search';
        const row = (id: string) => screen.findByTestId(`sidebar-machines-offline.row.machine:${HOME}:${id}`);
        const includes = String.prototype.includes;
        let matches = 0;
        const matching = vi.spyOn(String.prototype, 'includes').mockImplementation(function (this: string, search, position) {
            if (/^offline-\d+$/.test(this) && (search === 'offline-1' || search === 'offline-359')) matches += 1;
            return includes.call(this, search, position);
        });
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            await screen.pressByTestIdAsync('sidebar-machines-offline.toggle');
            await act(async () => typing(screen, query)('offline-1'));
            expect(matches).toBe(360);
            expect(row('offline-1')).toBeTruthy();
            expect(screen.findByTestId('sidebar-machines-offline.all')).toBeTruthy();
            expect(toggle().props.accessibilityLabel).toContain('allMachines.offlineCount:360');
            const oldToggle = toggle().props.onPress;
            const relativeCopy = () => screen.findAll(node => typeof node.type === 'string'
                && typeof node.props.children === 'string' && node.props.children.includes('time.'))
                .map(node => node.props.children);
            const firstCopy = relativeCopy();
            const stored = storage.getState().machineRecordsByServerId[HOME]![online.id]!;
            const resources = stored.daemonState!.resources!;
            const reason = resources.attention.reasons[0]!;
            clock.mockReturnValue(now + 4 * 60_000);
            matches = 0;
            await act(async () => storage.getState().applyMachines([{ ...stored, daemonStateVersion: stored.daemonStateVersion + 1,
                daemonState: { ...stored.daemonState, resources: { ...resources,
                    attention: { ...resources.attention, reasons: [{ ...reason, since: reason.since + 60_000 }] } } },
            }], false, { sourceServerId: HOME, sourceAccountId: SCOPE.accountId }));
            expect.soft(matches, 'offline-title evaluations on an online attention receipt').toBe(0);
            expect.soft(toggle().props.onPress).toBe(oldToggle);
            // The held matches do not hold the time-dependent copy on the visible rows.
            expect(relativeCopy()).not.toEqual(firstCopy);
            matches = 0;
            await act(async () => typing(screen, query)(' OFFLINE-1 '));
            expect(matches).toBe(0);
            await act(async () => typing(screen, query)('offline-359'));
            expect(matches).toBe(360);
            expect(row('offline-359')).toBeTruthy();
            expect(screen.findByTestId('sidebar-machines-offline.all')).toBeNull();
            const original = offline[359]!;
            const renamed = { ...original, metadata: { ...original.metadata!, displayName: 'Renamed' } };
            state.groups = [{ ...group, machines: [online, ...offline.slice(0, -1), renamed] }];
            await publishMachineInventoryForTest(SCOPE, state.groups[0]!.machines);
            const { SidebarMachinesPopoverContent } = await import('./SidebarMachinesPopoverContent');
            await screen.update(<SidebarMachinesPopoverContent close={() => {}} maxHeight={520} />);
            expect(row(original.id)).toBeNull();
            await act(async () => typing(screen, query)('renamed'));
            expect(row(original.id)?.props.accessibilityLabel).toBe('Renamed');
            await act(async () => typing(screen, query)('offline-1'));
            await act(async () => publishMachineActivityForTest([offline[1]!], { active: true, activeAt: Date.now() }));
            expect(row('offline-1')).toBeNull();
            expect(toggle().props.accessibilityLabel).toContain('allMachines.offlineCount:359');
            await screen.pressByTestIdAsync('sidebar-machines-offline.all');
            expect(routerPush).toHaveBeenLastCalledWith(expect.stringContaining('/machines'));
        } finally { matching.mockRestore(); clock.mockRestore(); await screen.unmount(); }
    });

    it('lists the machine collection groups the list column shows, then pools', async () => {
        const screen = await renderPopover();
        // The column's own model decides the groups and their titles; the popover adds none and drops none.
        const { buildMachineCollection } = await import('@/components/settings/machines/collection/machineCollectionModel');
        const column = buildMachineCollection({ groups: state.groups, groupedByHome: false, managedByServerId: state.managed });
        expect(column.sections.map(section => section.title)).toEqual([
            // Lab `R`: your machines, the ones Happier created, then each member's shared machines.
            'machines.destinations.yours', 'machines.destinations.created', 'machines.destinations.shared:Alice',
        ]);
        expect(await labels(screen)).toEqual([...column.sections.map(section => section.title), 'machinePools.title']);
        expect(screen.findByTestId(`settings.machinePools.row.${HOME}.${pool.pool.id}`)).toBeTruthy();
    });

    it('filters held machines by kind and status through the shared menu without offering unsupported facts', async () => {
        const screen = await renderPopover();
        await screen.pressByTestIdAsync('sidebar-machines-search');
        const trigger = 'sidebar-machines-filter-open';
        expect(readCollectionFilterProperty(screen.root, trigger, 'kind')).toBeDefined();
        expect(readCollectionFilterProperty(screen.root, trigger, 'status')).toBeDefined();
        expect(readCollectionFilterProperty(screen.root, trigger, 'home')).toBeUndefined();
        expect(readCollectionFilterProperty(screen.root, trigger, 'pool')).toBeUndefined();
        await checkCollectionFilterValue(screen.root, trigger, 'kind', 'machine');
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.mine`)).toBeTruthy();
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.${pending.id}`)).toBeNull();
        await checkCollectionFilterValue(screen.root, trigger, 'status', 'offline');
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.mine`)).toBeNull();
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.edge`)).toBeTruthy();
        await removeCollectionFilterCondition(screen.root, trigger, 'status');
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.mine`)).toBeTruthy();
    });

    it('opens search and its status filter while a machine is offline', async () => {
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: [
            machine('mine'), machine('away', { active: false, activeAt: 1 }),
        ] }];
        state.managed = {};
        state.pools = [];
        const screen = await renderPopover();
        await screen.pressByTestIdAsync('sidebar-machines-search');
        expect(screen.findByTestId('sidebar-machines-search-header')).toBeTruthy();
        await checkCollectionFilterValue(screen.root, 'sidebar-machines-filter-open', 'status', 'offline');
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.away`)).toBeTruthy();
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.mine`)).toBeNull();
    });

    it('keeps offline and zero-metric roster marks quiet while the roster still measures', async () => {
        const { MachineResourceLiveDemand } = await import('@/sync/domains/machines/resources/useMachineResourceLiveDemand');
        const originalMetrics = storage.getState().localSettings.uiMachineSummaryMetrics;
        const machines = [
            machine('meter-online'), machine('meter-offline', { active: false, activeAt: 1 }),
        ];
        state.groups = [{ ...state.groups[0]!, machines }];
        state.managed = {}; state.pools = [];
        await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: [] }));
        let shellProbes = 0;
        let contentHeight = 640;
        const marks = new Map<object, ReturnType<typeof vi.fn>>();
        const content = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 360, height: contentHeight }) };
        const screen = await renderPopover({ createNodeMock: element => {
            const testID = element.props.testID;
            if (testID === 'sidebar-machines-list') return { getInnerViewRef: () => content };
            if (testID === 'sidebar-machines-list.rows' || (typeof testID === 'string' && testID.startsWith('sidebar-machines-row-window.'))) {
                return { getBoundingClientRect: () => { shellProbes++; return { left: 0, top: 0, width: 360, height: 60 }; } };
            }
            if (element.props.collapsable !== false) return null;
            const probe = vi.fn(() => ({ left: 0, top: 16, width: 24, height: 24 }));
            const node = { getBoundingClientRect: probe };
            marks.set(node, probe);
            return node;
        } });
        try {
            const list = screen.findAll(node => node.props?.testID === 'sidebar-machines-list' && typeof node.props?.onLayout === 'function')[0]!;
            const layout = () => act(async () => {
                list.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 300 } } });
                list.props.onContentSizeChange?.(360, ++contentHeight);
            });
            await layout();
            const row = (id: string) => screen.root.findAll(node => node.props?.testID === `sidebar-machines-row.${HOME}.${id}`)[0]!;
            const anchor = () => row('meter-online').findByType(MachineResourceLiveDemand);
            const markNode = anchor().props.viewportRef?.current;
            if (typeof markNode !== 'object' || markNode === null) throw new Error('Online roster mark did not attach');
            const measure = marks.get(markNode)!;
            expect(measure).toBeDefined();
            expect(shellProbes).toBeGreaterThan(0);
            expect(measure).not.toHaveBeenCalled();
            await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: ['cpu'] }));
            expect(anchor().props.viewportRef?.current).toBe(markNode);
            expect(measure).toHaveBeenCalled();

            await screen.pressByTestIdAsync('sidebar-machines-search');
            await checkCollectionFilterValue(screen.root, 'sidebar-machines-filter-open', 'status', 'offline');
            const offline = row('meter-offline').findByType(MachineResourceLiveDemand);
            const offlineMark = offline.props.viewportRef?.current;
            if (typeof offlineMark !== 'object' || offlineMark === null) throw new Error('Offline roster mark did not attach');
            const offlineProbe = marks.get(offlineMark)!;
            expect(offlineProbe).toBeDefined();
            const before = shellProbes;
            await layout();
            expect(shellProbes).toBeGreaterThan(before);
            expect(offlineProbe).not.toHaveBeenCalled();
        } finally { await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: originalMetrics })); }
    });

    it('does no Session classification while search shows only an offline Machine', async () => {
        const activity = await import('@/activity/source/buildActivityOverviewFromSource');
        const walk = activity.forEachActivitySummaryCandidate;
        let visits = 0;
        const projection = vi.spyOn(activity, 'forEachActivitySummaryCandidate').mockImplementation((params, visit) =>
            walk(params, candidate => { visits++; visit(candidate); }));
        const machines = Array.from({ length: 400 }, (_, index) => machine(index === 0 ? 'mine' : `worker-${index}`));
        machines[1] = machine('away', { active: false, activeAt: 1 });
        state.groups = [{ ...state.groups[0]!, machines }];
        state.managed = {}; state.pools = [];
        const sessions = Array.from({ length: 2_000 }, (_, index) => workingOn(`working-${index}`, machines[index % 400]!.id));
        const publish = (next: readonly Session[]) => storage.getState().applyServerScopedSessionListRows(
            HOME, next.map(session => buildSessionListRenderableFromSession(session)), { source: 'ordinary', mode: 'append' });
        activityBoundary.real = true;
        try {
            await act(async () => {
                storage.setState({ isDataReady: true });
                publish(sessions);
            });
            const screen = await renderPopover();
            expect(visits).toBeGreaterThanOrEqual(2_000);
            await screen.pressByTestIdAsync('sidebar-machines-search');
            await checkCollectionFilterValue(screen.root, 'sidebar-machines-filter-open', 'status', 'offline');
            expect(screen.findByTestId(`sidebar-machines-row.${HOME}.away`)).toBeTruthy();
            visits = 0;
            await act(async () => { publish([{ ...sessions[0]!, seq: 3, thinking: false }]); });
            const offlineVisits = visits;
            await removeCollectionFilterCondition(screen.root, 'sidebar-machines-filter-open', 'status');
            await act(async () => typing(screen, 'sidebar-machines-search-header')('mine'));
            const onlineId = `sidebar-machines-row.${HOME}.mine`;
            expect(screen.getTextContent()).toContain('machineDetailPage.work.working:4');
            expect(screen.findByTestId(onlineId)?.props.accessibilityLabel).toContain('machineDetailPage.work.working:4');
            expect(offlineVisits).toBe(0);
        } finally {
            activityBoundary.real = false;
            projection.mockRestore();
        }
    });

    it('keeps the recovery row accessible after the last active creation moves to Archive', async () => {
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: [] }];
        state.pools = [];
        state.source = source([]);
        const screen = await renderPopover();
        const row = `sidebar-machines-row.${HOME}.${pending.id}`;
        expect(screen.findByTestId(row)).toBeTruthy();
        const { SidebarMachinesPopoverContent } = await import('./SidebarMachinesPopoverContent');
        state.managed = { [HOME]: [{ ...pending, allocation: 'confirmed-absent', desired: 'delete', archivedAt: 1 }] };
        await screen.update(<SidebarMachinesPopoverContent close={() => {}} maxHeight={520} />);
        expect(screen.findByTestId(row)).toBeTruthy();
        expect(await labels(screen)).toContain('managedCleanup.archiveTitle');
    });

    it("says what each machine is doing from the Activity classifier's per-machine count, and folds offline machines", async () => {
        const sessions = [workingOn('s1', 'mine'), workingOn('s2', 'mine'), workingOn('s3', 'shared')];
        await act(async () => {
            storage.setState({ isDataReady: true });
            storage.getState().applyServerScopedSessionListRows(HOME, sessions.map(session => buildSessionListRenderableFromSession(session)),
                { source: 'ordinary', mode: 'append' });
        });
        const screen = await renderPopover();
        const { Item } = await import('@/components/ui/lists/Item');
        const row = (id: string) => screen.findAllByType(Item).find(node => node.props.testID === `sidebar-machines-row.${HOME}.${id}`);
        // The second line says what the machine is (This computer) and what it is doing (round 3).
        const line = (id: string) => (row(id)?.props.subtitle as React.ReactElement<{ children: unknown }> | undefined)?.props.children;
        expect(line('mine')).toBe('settingsMachines.thisComputerTitle · machineDetailPage.work.working:2');
        expect(line('shared')).toBe('machineDetailPage.work.working:1');
        // An offline machine is not a row: it is counted in the one fold pinned under the list.
        expect(row('edge')).toBeUndefined();
        expect(screen.findByTestId('sidebar-machines-offline.toggle')).toBeTruthy();
        expect(screen.findByTestId('sidebar-machines-working')?.props.children).toBe('machineDetailPage.work.working:3');
    });

    it('opens the offline fold as a short window with type-to-find, the rest left to All machines', async () => {
        const offline = Array.from({ length: 9 }, (_, index) => machine(`away-${index}`, { active: false, activeAt: 1_000 + index }));
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: [machine('mine'), ...offline] }];
        state.managed = {};
        state.pools = [];
        const screen = await renderPopover();
        const toggle = screen.findByTestId('sidebar-machines-offline.toggle')!;
        expect(toggle.props.accessibilityLabel).toContain('allMachines.offlineCount:9');
        expect(screen.findByTestId('sidebar-machines-offline.window')).toBeNull();
        await act(async () => { toggle.props.onPress(); });
        // One instance per row (the pressable's host nodes repeat its test id).
        const rows = () => [...new Map(screen.findAll(node => typeof node.props?.testID === 'string' && node.props.testID.startsWith('sidebar-machines-offline.row.')
            && typeof node.props?.onPress === 'function').map(node => [node.props.testID as string, node] as const)).values()];
        // Never every offline machine at rest: the newest few, then where the rest are.
        expect(rows()).toHaveLength(7);
        expect(rows()[0]!.props.testID).toBe(`sidebar-machines-offline.row.machine:${HOME}:away-8`);
        expect(screen.findByTestId('sidebar-machines-offline.all')).toBeTruthy();
        await act(async () => { typing(screen, 'sidebar-machines-offline.search')('away-3'); });
        expect(rows().map(node => node.props.testID)).toEqual([`sidebar-machines-offline.row.machine:${HOME}:away-3`]);
        await act(async () => { rows()[0]!.props.onPress(); });
        await vi.waitFor(() => expect(routerPush).toHaveBeenLastCalledWith(`/machines/away-3?serverId=${HOME}`));
    });

    it('searches the online machines in place of the head, and points to the offline ones that match', async () => {
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: [
            machine('nl2'), machine('nl3'), machine('mac3'), machine('nl-old', { active: false, activeAt: 1 }),
        ] }];
        state.managed = {};
        state.pools = [];
        const screen = await renderPopover();
        await screen.pressByTestIdAsync('sidebar-machines-search');
        expect(screen.findByTestId('sidebar-machines-search-header')).toBeTruthy();
        expect(screen.findByTestId('sidebar-machines-presence')).toBeNull();
        await act(async () => { typing(screen, 'sidebar-machines-search-header')('nl'); });
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.nl2`)).toBeTruthy();
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.nl3`)).toBeTruthy();
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.mac3`)).toBeNull();
        // The offline match opens the fold with the same words.
        await act(async () => { screen.findByTestId('sidebar-machines-search-offline')!.props.onPress(); });
        expect(screen.findByTestId('sidebar-machines-search-header')).toBeNull();
        expect(screen.findByTestId(`sidebar-machines-offline.row.machine:${HOME}:nl-old`)).toBeTruthy();
    });

    it('opens the same offline machines counted by a hostname search', async () => {
        const renamed = machine('renamed');
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: [
            machine('online'), { ...renamed, active: false, activeAt: 1,
                metadata: { ...renamed.metadata!, host: 'older-hostname' } },
        ] }];
        state.managed = {};
        state.pools = [];
        const screen = await renderPopover();
        await screen.pressByTestIdAsync('sidebar-machines-search');
        await act(async () => { typing(screen, 'sidebar-machines-search-header')('older-hostname'); });
        await screen.pressByTestIdAsync('sidebar-machines-search-offline');
        expect(screen.findByTestId(`sidebar-machines-offline.row.machine:${HOME}:renamed`)).toBeTruthy();
    });

    it('counts each searched section against its own machines, not the whole fleet', async () => {
        const shared = (id: string) => machine(id, { isShared: true, access: { custodian: { accountId: 'alice', displayName: 'Alice' },
            role: 'use', resourceMode: 'plain', accessState: 'ready' } as Machine['access'] });
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: [
            machine('nl2'), machine('nl3'), machine('mac3'), shared('nl-shared'),
        ] }];
        state.managed = {};
        state.pools = [];
        const screen = await renderPopover();
        await screen.pressByTestIdAsync('sidebar-machines-search');
        await act(async () => { typing(screen, 'sidebar-machines-search-header')('nl'); });
        const { CollectionListGroupLabel } = await import('@/components/ui/lists/collection/CollectionList');
        const counts = screen.findAllByType(CollectionListGroupLabel).map(node => node.props.count);
        expect(counts.sort()).toEqual(['allMachines.matchCount:1/1', 'allMachines.matchCount:2/3']);
    });

    it('names columns only in the group that has measured readings', async () => {
        const { CollectionListGroupLabel } = await import('@/components/ui/lists/collection/CollectionList');
        const originalMetrics = storage.getState().localSettings.uiMachineSummaryMetrics;
        const reading = createDeferred<unknown>();
        resourceRpc.mockImplementation(({ method, machineId }: { method: string; machineId: string }) => method === RPC_METHODS.MACHINES_VITALS_GET && machineId === 'mine'
            ? reading.promise : new Promise(() => {}));
        await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: ['cpu'] }));
        try {
            const online = await renderPopover();
            const captionedGroups = () => online.findAllByType(CollectionListGroupLabel)
                .filter(group => group.findAll(node => node.props?.testID === 'machines.summary.column-captions').length > 0)
                .map(group => group.props.title);
            expect(online.findByTestId(`sidebar-machines-row.${HOME}.mine`)).toBeTruthy();
            expect(online.findByTestId(`sidebar-machines-row.${HOME}.${pending.id}`)).toBeTruthy();
            expect(captionedGroups()).toEqual([]);
            await act(async () => {
                const read = machineResourceStore.read({ ...SCOPE, expectedAccountId: SCOPE.accountId, machineId: 'mine', view: 'summary' });
                reading.resolve({ state: 'reporting', sample: { v: 1, sampledAt: Date.now(), intervalMs: 15_000,
                    cpu: { reported: true, busyPct: 20 }, memory: { reported: false, reason: 'unavailable' },
                    disk: { reported: false, reason: 'unavailable' }, network: { reported: true, rxBps: 8e6, txBps: 5e5 } },
                series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } });
                await read;
            });
            expect(captionedGroups()).toEqual(['machines.destinations.yours']);
            await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: ['memory'] }));
            expect(captionedGroups()).toEqual([]);
            await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: ['network'] }));
            const summary = online.findByTestId(`sidebar-machines-row.${HOME}.mine.summary`)!;
            expect(summary.findAll(node => node.props.children === 'machineSummary.rate').length).toBeGreaterThan(0);
            expect(captionedGroups()).toEqual(['machines.destinations.yours']);
        } finally {
            machineResourceStore.reset(); resourceRpc.mockReset();
            await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: originalMetrics }));
        }
    });

    it('labels a failed reading on its row and hides freshness while all metrics are off', async () => {
        const originalMetrics = storage.getState().localSettings.uiMachineSummaryMetrics;
        const sampledAt = Date.now();
        const answer = { state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
            cpu: { reported: true, busyPct: 20 }, memory: { reported: false, reason: 'unavailable' },
            disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        let failed = true;
        resourceRpc.mockImplementation(async ({ machineId, method }) => {
            if (method !== RPC_METHODS.MACHINES_VITALS_GET) return new Promise(() => {});
            if (machineId === 'mine' && failed) throw new Error('transport unavailable');
            return answer;
        });
        await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: ['cpu'] }));
        const screen = await renderPopover();
        const key = { serverId: HOME, expectedAccountId: SCOPE.accountId, view: 'summary' as const };
        const row = () => screen.findByTestId(`sidebar-machines-row.${HOME}.mine`)!;
        const unavailable = () => row().findAll(node => typeof node.type === 'string' && node.props.children === 'common.unavailable').length;
        try {
            expect(unavailable()).toBe(0);
            await act(async () => {
                await Promise.all(['mine', 'shared'].map(machineId => machineResourceStore.read({ ...key, machineId })));
            });
            expect(screen.findByTestId('machines.summary.stale-action')).not.toBeNull();
            expect.soft(unavailable()).toBe(1);
            const calls = resourceRpc.mock.calls.length;
            await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: [] }));
            expect.soft(screen.findByTestId('sidebar-machines-presence')).not.toBeNull();
            expect.soft(screen.findByTestId('machines.summary.stale-action')).toBeNull();
            expect(resourceRpc.mock.calls).toHaveLength(calls);
            await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: ['cpu'] }));
            expect(screen.findByTestId('machines.summary.stale-action')).not.toBeNull();
            failed = false;
            await screen.pressByTestIdAsync('machines.summary.stale-action');
            await vi.waitFor(() => expect(screen.findByTestId('machines.summary.stale-action')).toBeNull());
            expect(unavailable()).toBe(0);
            expect(screen.findByTestId(`sidebar-machines-row.${HOME}.mine.summary`)).not.toBeNull();
        } finally {
            await screen.unmount();
            await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics: originalMetrics }));
        }
    });

    it('opens a machine and All machines through the rail door', async () => {
        const screen = await renderPopover();
        // The press measures the row's mark first (its rectangle travels to the page header), then navigates.
        await act(async () => { screen.findByTestId(`sidebar-machines-row.${HOME}.shared`)!.props.onPress(); });
        await vi.waitFor(() => expect(routerPush).toHaveBeenLastCalledWith(`/machines/shared?serverId=${HOME}`));
        await screen.pressByTestIdAsync('sidebar-machines-all');
        expect(routerPush).toHaveBeenLastCalledWith('/machines');
    });

    it('shows a pending retained-summary refresh again when search closes', async () => {
        const screen = await renderPopover();
        const key = { ...SCOPE, expectedAccountId: SCOPE.accountId, machineId: 'mine', view: 'summary' as const };
        const snapshot = { state: 'reporting', sample: { v: 1, sampledAt: Date.now(), intervalMs: 15_000,
            cpu: { reported: true, busyPct: 20 }, memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20,
                pressure: { level: 'calm', source: 'psi' } }, disk: { reported: true, volumes: [] },
            network: { reported: true, rxBps: 12, txBps: 3 } }, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        resourceRpc.mockResolvedValue(snapshot);
        await act(async () => machineResourceStore.read(key));
        const pending = createDeferred<typeof snapshot>();
        resourceRpc.mockReturnValueOnce(pending.promise);
        let refresh: Promise<void> | undefined;
        const spinner = () => screen.findByTestId('sidebar-machines-refreshing');
        try {
            await act(async () => { refresh = machineResourceStore.read(key); });
            expect(spinner()).not.toBeNull();
            await screen.pressByTestIdAsync('sidebar-machines-search');
            expect(spinner()).toBeNull();
            await screen.pressByTestIdAsync('sidebar-machines-search-close');
            expect(spinner()).not.toBeNull();
            await act(async () => { pending.resolve(snapshot); await refresh; });
            expect(spinner()).toBeNull();
        } finally {
            pending.resolve(snapshot);
            await refresh;
        }
    });

    function attentionFleet(count = 400) {
        return Array.from({ length: count }, (_, index) => machine(`worker-${index}`, {
            ...(index === 2 ? { presenceProtocolVersion: 1 as const } : {}),
            daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
                host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 },
                attention: index < 40 ? { level: 'needs_you', reasons: [{ kind: 'memory_pressure', key: 'memory',
                    level: 'needs_you', metric: 'memory', pressure: 'critical', swapping: true, since: index + 1 }] }
                    : { level: 'calm', reasons: [] } } },
        }));
    }

    it('keeps quiet identifiers separate from long Machine names across the desktop popover', async () => {
        const name = 'NLDW3-5-36-32 Workshop Build Desk With An Extra Long Name';
        const ids = ['2c7e0000-0000-4000-8000-000000000001', '50600000-0000-4000-8000-000000000002'];
        const machines = attentionFleet(ids.length).map((row, index) => ({
            ...row, id: ids[index]!, metadata: { ...row.metadata!, displayName: name, host: 'shared-host' },
        }));
        const offline = machine('71ec0000-0000-4000-8000-000000000003', {
            active: false, activeAt: 1, metadata: { ...machines[0]!.metadata! },
        });
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: [...machines, offline] }];
        state.source = source([]);
        state.managed = {};
        state.pools = [];
        const screen = await renderPopover();
        const readRow = (testID: string) => {
            const row = screen.findHostByTestId(testID);
            expect(row?.props.accessibilityLabel).toContain(name);
            return row!.findAll(node => String(node.type) === 'Text' && typeof node.props.children === 'string')
                .map(node => node.props.children);
        };

        for (const id of ids) {
            const testID = `sidebar-machines-needs-you.${HOME}.${id}.header`;
            expect.soft(readRow(testID)).toEqual(expect.arrayContaining([name, `· ${id.slice(0, 4)}`]));
        }
        await screen.pressByTestIdAsync('sidebar-machines-offline.toggle');
        expect.soft(readRow(`sidebar-machines-offline.row.machine:${HOME}:${offline.id}`))
            .toEqual(expect.arrayContaining([name, `· ${offline.id.slice(0, 4)}`]));
        await screen.pressByTestIdAsync('sidebar-machines-search');
        for (const id of ids) {
            const testID = `sidebar-machines-row.${HOME}.${id}`;
            expect.soft(readRow(testID)).toEqual(expect.arrayContaining([name, `· ${id.slice(0, 4)}`]));
        }
    });

    it('keeps ordinary Machine filtering and open search held on an equal-membership rank swap', async () => {
        const collection = await import('@/components/settings/machines/collection/machineCollectionModel');
        const keyOf = vi.spyOn(collection, 'machineCollectionRowKey');
        const lower = String.prototype.toLocaleLowerCase;
        let searchMatches = 0;
        const lowercase = vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (this: string, ...args) {
            // The name owner also normalizes the drawn row's accessible name.
            if (this === 'worker-397' && new Error().stack?.includes('SidebarMachinesPopoverContent.tsx')) searchMatches++;
            return lower.apply(this, args);
        });
        const machines = attentionFleet().map((row, index) => index < 40 || index >= 397
            ? row : { ...row, active: false, activeAt: 1 });
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines }];
        state.source = source([]);
        state.managed = {}; state.pools = [];
        const screen = await renderPopover();
        const { PageCollectionVirtualizer } = await import('@happier-dev/plugin-ui/advanced');
        const readCells = () => screen.findAllByType(PageCollectionVirtualizer)[0]?.props.request.items as
            readonly { kind: string; key: string }[] | undefined;
        const header = (id: number) => `sidebar-machines-needs-you.${HOME}.worker-${id}.header`;
        const order = () => screen.findAll(node => typeof node.type === 'string' && typeof node.props.testID === 'string'
            && node.props.testID.startsWith('sidebar-machines-needs-you.') && node.props.testID.endsWith('.header'))
            .map(node => node.props.testID);
        const change = async (id: number, since: number | null) => {
            const row = storage.getState().machineRecordsByServerId[HOME]![`worker-${id}`]!;
            const resources = row.daemonState!.resources!;
            const reason = resources.attention.reasons[0]!;
            await act(async () => storage.getState().applyMachines([{ ...row, daemonStateVersion: row.daemonStateVersion + 1,
                daemonState: { ...row.daemonState, resources: { ...resources,
                    attention: since === null ? { level: 'calm', reasons: [] }
                        : { level: 'needs_you', reasons: [{ ...reason, since }] } } },
            }], false, { sourceServerId: HOME, sourceAccountId: SCOPE.accountId }));
        };
        try {
            expect(order().slice(0, 2)).toEqual([header(0), header(1)]);
            await screen.pressByTestIdAsync(header(1));
            const foldedIds = new Set(machines.slice(40, 397).map(machine => machine.id));
            const ordinaryVisits = () => keyOf.mock.calls.filter(([row]) => row.kind === 'machine' && foldedIds.has(row.machineId)).length;
            const ordinary = readCells()?.filter(cell => cell.kind === 'machine') ?? [];
            expect(ordinary.length).toBeGreaterThan(0);
            keyOf.mockClear();
            await change(1, 0);
            expect(order().slice(0, 2)).toEqual([header(1), header(0)]);
            expect(screen.findByTestId(`sidebar-machines-needs-you.${HOME}.worker-1.open`)).toBeTruthy();
            expect.soft(ordinaryVisits(), 'folded ordinary candidates on rank swap').toBe(0);
            expect.soft(readCells()?.filter(cell => cell.kind === 'machine').every((cell, index) => cell === ordinary[index])).toBe(true);
            await screen.pressByTestIdAsync('sidebar-machines-search');
            await act(async () => typing(screen, 'sidebar-machines-search-header')('worker'));
            searchMatches = 0; keyOf.mockClear();
            const searchCells = readCells();
            await change(1, 2);
            expect.soft(ordinaryVisits(), 'folded ordinary candidates on rank swap with search open').toBe(0);
            expect.soft(searchMatches, 'ordinary title matching after rank change').toBe(0);
            expect.soft(readCells(), 'search topology after rank change').toBe(searchCells);
            await screen.pressByTestIdAsync('sidebar-machines-search-close');
            expect(order().slice(0, 2)).toEqual([header(0), header(1)]);
            expect(screen.findByTestId(`sidebar-machines-needs-you.${HOME}.worker-1.open`)).toBeTruthy();
            await change(0, null);
            expect(order()).not.toContain(header(0));
            expect(readCells()?.filter(row => row.key === `machine:${HOME}:worker-0`).map(row => row.kind)).toEqual(['machine']);
        } finally { keyOf.mockRestore(); lowercase.mockRestore(); }
    });

    it('releases the sidebar working-count source for a passive flat endpoint and rereads it on focus', async () => {
        const activity = await import('@/activity/source/sharedActivitySourceProjection');
        const read = activity.useSharedActivitySourceProjection;
        const lifecycle: string[] = [];
        const observe = vi.spyOn(activity, 'useSharedActivitySourceProjection').mockImplementation((...args) => {
            React.useEffect(() => {
                if (args[0].name !== 'createMachineWorkingCountsProjector') return;
                lifecycle.push('acquire');
                return () => { lifecycle.push('release'); };
            }, [args[0]]);
            return read(...args);
        });
        const online = machine('endpoint');
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle',
            machines: [online, machine('offline', { active: false, activeAt: 1 })] }];
        state.source = source([]);
        state.pools = [];
        state.managed = { [HOME]: Array.from({ length: 60 }, (_, index) => {
            const id = `pending-${index}`;
            return { ...pending, id, launch: { ...pending.launch, name: id } };
        }) };
        let offset = 0;
        class Shell extends EventTarget {
            readonly dataset = { collectionRow: `machine:${HOME}:${online.id}` };
            closest() { return this; }
            getBoundingClientRect() { return { left: 0, top: -offset, width: 360, height: 9000 }; }
        }
        const origin = new Shell();
        const root = new Shell();
        const endpoint = new Shell();
        vi.stubGlobal('HTMLElement', Shell);
        vi.stubGlobal('Element', Shell);
        vi.stubGlobal('Node', EventTarget);
        const screen = await renderPopover({ createNodeMock: element => {
            if (element.props.testID === 'sidebar-machines-list') return { getInnerViewRef: () => origin, scrollTo() {} };
            return element.props.testID === 'sidebar-machines-list.rows' ? root : null;
        } });
        const row = () => screen.findByTestId(`sidebar-machines-row.${HOME}.endpoint`);
        try {
            await screen.pressByTestIdAsync('sidebar-machines-search');
            const list = screen.findAll(node => node.props?.testID === 'sidebar-machines-list' && typeof node.props?.onLayout === 'function')[0]!;
            await act(async () => list.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 160 } } }));
            expect(row()).toBeTruthy();
            expect(lifecycle.at(-1)).toBe('acquire');
            lifecycle.length = 0;
            await act(async () => {
                offset = 1600;
                list.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offset },
                    contentSize: { width: 360, height: 9000 }, layoutMeasurement: { width: 360, height: 160 } } });
            });
            expect(row()).toBeTruthy();
            expect.soft(lifecycle).toEqual(['release']);
            const session = workingOn('endpoint-work', online.id);
            await act(async () => {
                storage.getState().applyServerScopedSessionListRows(HOME, [buildSessionListRenderableFromSession(session)],
                    { source: 'ordinary', mode: 'append' });
            });
            const focus = new Event('focusin');
            Object.defineProperty(focus, 'target', { value: endpoint });
            await act(async () => { root.dispatchEvent(focus); });
            expect.soft(lifecycle).toEqual(['release', 'acquire']);
            expect(row()?.props.accessibilityLabel).toContain('machineDetailPage.work.working:1');
            await screen.pressByTestIdAsync(`sidebar-machines-row.${HOME}.endpoint`);
            expect(routerPush).toHaveBeenLastCalledWith(`/machines/endpoint?serverId=${HOME}`);
        } finally { await screen.unmount(); observe.mockRestore(); vi.unstubAllGlobals(); }
    });

    it('holds the accessible fleet title across search edits on a 400-Machine roster', async () => {
        const attention = await import('@/sync/domains/machines/resources/useMachineAttention');
        const readAttention = attention.useMachineAttention;
        let projection: ReturnType<typeof readAttention> | undefined;
        const project = vi.spyOn(attention, 'useMachineAttention').mockImplementation(groups => {
            projection = readAttention(groups);
            return projection;
        });
        const sentences = await import('@/components/machines/summary/machineResourceSentences');
        const fleetTitle = vi.spyOn(sentences, 'describeFleetTitle');
        const reachability = await import('@/sync/domains/machines/reachability/machineReachability');
        const reachable = vi.spyOn(reachability, 'isMachineReachable');
        const machines = attentionFleet();
        const stringify = JSON.stringify;
        let encodedTargets = 0;
        let encodedIds = 0;
        const encode = vi.spyOn(JSON, 'stringify').mockImplementation((value, ...args: unknown[]) => {
            if (Array.isArray(value) && value.length === 1 && Array.isArray(value[0]?.machineIds) && 'accountScope' in value[0]) {
                encodedTargets++;
                encodedIds += value[0].machineIds.length;
            }
            return Reflect.apply(stringify, JSON, [value, ...args]);
        });
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines }];
        state.source = source([]);
        try {
            const screen = await renderPopover();
            const readTitle = () => screen.findAll(node => node.props?.testID === 'sidebar-machines-popover-content'
                && typeof node.props?.accessibilityLabel === 'string')[0]?.props.accessibilityLabel;
            expect(readTitle()).toBe('machineAttention.fleet.count:40');
            reachable.mockClear();
            await act(async () => storage.getState().applyMachineActivityUpdates(
                [{ id: 'worker-399', active: true, activeAt: Date.now() + 1 }],
                { sourceServerId: HOME, sourceAccountId: SCOPE.accountId }));
            const visits = reachable.mock.calls.map(([, row]) => row?.id);
            expect({ visits: visits.length, machineIds: [...new Set(visits)].slice(0, 3) })
                .toEqual({ visits: 1, machineIds: ['worker-399'] });
            expect(readTitle()).toBe('machineAttention.fleet.count:40');
            const publishPresence = (active: boolean, activeAt: number) => storage.getState().applyMachineActivityUpdates(
                [{ id: 'worker-2', active, activeAt }], { sourceServerId: HOME, sourceAccountId: SCOPE.accountId });
            await act(async () => publishPresence(false, Date.now() + 2));
            expect(readTitle()).toBe('machineAttention.fleet.count:39');
            expect(screen.findByTestId(`sidebar-machines-needs-you.${HOME}.worker-2.header`)).toBeNull();
            await act(async () => publishPresence(true, Date.now() + 3));
            expect(readTitle()).toBe('machineAttention.fleet.count:40');
            const attentionHeader = () => screen.findByTestId(`sidebar-machines-needs-you.${HOME}.worker-2.header`);
            const uniqueName = attentionHeader()?.props.accessibilityLabel;
            expect(uniqueName).toContain('worker-2');
            await screen.pressByTestIdAsync('sidebar-machines-search');
            fleetTitle.mockClear();
            expect(encodedIds).toBeGreaterThanOrEqual(400);
            encodedTargets = 0;
            encodedIds = 0;
            for (const query of ['w', 'wo', 'worker-399']) await act(async () => typing(screen, 'sidebar-machines-search-header')(query));
            expect(readTitle()).toBe('machineAttention.fleet.count:40');
            expect(fleetTitle).toHaveBeenCalledTimes(0);
            expect({ encodedTargets, encodedIds }).toEqual({ encodedTargets: 0, encodedIds: 0 });

            const scope = { sourceServerId: HOME, sourceAccountId: SCOPE.accountId };
            const original = storage.getState().machineRecordsByServerId[HOME]!['worker-0']!;
            const initialProjection = projection!;
            reachable.mockClear();
            const metadata = { ...original, metadataVersion: original.metadataVersion + 1,
                metadata: { ...original.metadata!, happyCliVersion: 'unrelated-worker-version' } };
            await act(async () => storage.getState().applyMachines([metadata], false, scope));
            const metadataVisits = reachable.mock.calls.map(([, row]) => row?.id);
            expect(projection).toBe(initialProjection);
            expect(readTitle()).toBe('machineAttention.fleet.count:40');

            const changed = { ...metadata, daemonStateVersion: metadata.daemonStateVersion + 1, daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
                host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } } } };
            reachable.mockClear();
            await act(async () => storage.getState().applyMachines([changed], false, scope));
            const reasonVisits = reachable.mock.calls.map(([, row]) => row?.id);
            const removed = initialProjection.rankedKeys.filter(key => !projection!.entriesByKey.has(key));
            expect(readTitle()).toBe('machineAttention.fleet.count:39');
            expect(encodedTargets).toBe(0);
            expect({ metadataVisits: metadataVisits.length, reasonVisits: reasonVisits.length, removed })
                .toEqual({ metadataVisits: 1, reasonVisits: 1, removed: [JSON.stringify([HOME, 'worker-0'])] });
            expect(new Set([...metadataVisits, ...reasonVisits])).toEqual(new Set(['worker-0']));

            const joined = machine('worker-399-new', { daemonState: machines[399]!.daemonState,
                metadata: { ...machines[2]!.metadata!, displayName: 'worker-2' } });
            const next = [changed, ...machines.slice(2, 399), joined];
            expect(screen.findByTestId(`sidebar-machines-row.${HOME}.worker-399`)).not.toBeNull();
            await act(async () => {
                await publishMachineInventoryForTest(SCOPE, next);
                publishMachineActivityForTest(next);
            });
            state.groups = [{ ...state.groups[0]!, machines: next }];
            const { SidebarMachinesPopoverContent } = await import('./SidebarMachinesPopoverContent');
            await screen.update(<SidebarMachinesPopoverContent close={() => {}} maxHeight={520} />);
            expect(readTitle()).toBe('machineAttention.fleet.count:38');
            expect(screen.findByTestId(`sidebar-machines-row.${HOME}.worker-399`)).toBeNull();
            await act(async () => typing(screen, 'sidebar-machines-search-header')('worker-2'));
            expect(screen.findByTestId(`sidebar-machines-row.${HOME}.worker-399-new`)).not.toBeNull();
            await screen.pressByTestIdAsync('sidebar-machines-search-close');
            expect(attentionHeader()?.props.accessibilityLabel).toContain('worker-2');
            expect(attentionHeader()?.props.accessibilityLabel).not.toBe(uniqueName);
        } finally {
            encode.mockRestore();
            fleetTitle.mockRestore();
            reachable.mockRestore();
            project.mockRestore();
        }
    });

    it('selects one latest guard action across 400 entries and skips guard selection during search', async () => {
        const attention = await import('@/sync/domains/machines/resources/useMachineAttention');
        const read = attention.useMachineAttention;
        const wrapped = new WeakMap<ReturnType<typeof read>['guardEntries'], ReturnType<typeof read>['guardEntries']>();
        let visits = 0;
        const instrument = vi.spyOn(attention, 'useMachineAttention').mockImplementation(groups => {
            const result = read(groups);
            const candidates = result.guardEntries ?? ('entries' in result
                ? (result.entries as typeof result.guardEntries) : []);
            let entries = wrapped.get(candidates);
            if (!entries) {
                entries = [...candidates];
                // Observe the real selection walking only reporting guard candidates.
                Object.defineProperty(entries, Symbol.iterator, { value: function* () {
                    for (const entry of candidates) {
                        visits++;
                        yield entry;
                    }
                } });
                wrapped.set(candidates, entries);
            }
            return { ...result, guardEntries: entries, ...('entries' in result ? { entries } : {}) };
        });
        const at = Date.now();
        const machines = Array.from({ length: 400 }, (_, index) => machine(`guard-${index}`, {
            daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
                host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] },
                ...(index > 397 ? { lastAutomaticAction: { at: at + index, kind: 'stopped_session',
                    entryId: `guard-action-${index}`, undoable: true, facts: { rule: 'idle_sessions' } } } : {}) } },
        }));
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines }];
        state.source = source([]);
        try {
            const screen = await renderPopover();
            const undoId = `sidebar-machines-guard.${HOME}.guard-399.undo`;
            expect(screen.findByTestId(undoId)).not.toBeNull();
            expect(visits).toBe(2);
            await screen.pressByTestIdAsync('sidebar-machines-search');
            expect(screen.findByTestId(undoId)).toBeNull();
            visits = 0;
            const latestMachine = machines[399]!;
            await act(async () => publishMachineInventoryForTest(SCOPE, [...machines.slice(0, -1), { ...latestMachine, daemonStateVersion: 2,
                daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
                host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } } } }]));
            expect(visits).toBe(0);
            await screen.pressByTestIdAsync('sidebar-machines-search-close');
            expect(screen.findByTestId(`sidebar-machines-guard.${HOME}.guard-398.undo`)).not.toBeNull();
        } finally { instrument.mockRestore(); }
    });

    it('keeps the next Guard receipt available while the previous Undo settles', async () => {
        const guarded = (entryId: string) => machine('mine', { storageMode: 'plain', daemonState: { resources: {
            v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 },
            attention: { level: 'calm', reasons: [] },
            lastAutomaticAction: { at: Date.now(), kind: 'stopped_session', entryId, undoable: true, facts: { rule: 'idle_sessions' } },
        } } });
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle',
            machines: [guarded('first')] }];
        state.source = source([]);
        const firstReply = createDeferred<{ ok: true }>();
        resourceRpc.mockImplementation(async ({ method, payload }) => {
            if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO) {
                return payload && typeof payload === 'object' && 'entryId' in payload && payload.entryId === 'first'
                    ? firstReply.promise : { ok: true };
            }
            throw new Error(`Unexpected ${method}`);
        });
        const screen = await renderPopover();
        const undo = `sidebar-machines-guard.${HOME}.mine.undo`;
        try {
            await screen.pressByTestIdAsync(undo);
            await vi.waitFor(() => expect(resourceRpc).toHaveBeenCalledWith(expect.objectContaining({
                method: RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO, payload: expect.objectContaining({ entryId: 'first' }),
            })));
            const next = guarded('second');
            state.groups = [{ ...state.groups[0]!, machines: [next] }];
            await act(async () => {
                await publishMachineInventoryForTest(SCOPE, [next]);
                publishMachineActivityForTest([next]);
            });
            const { SidebarMachinesPopoverContent } = await import('./SidebarMachinesPopoverContent');
            await screen.update(<SidebarMachinesPopoverContent close={() => {}} maxHeight={520} />);
            await act(async () => { firstReply.resolve({ ok: true }); });
            expect(screen.findByTestId(undo)).not.toBeNull();
            expect(screen.findByTestId(undo)?.props.disabled).toBeFalsy();
            await screen.pressByTestIdAsync(undo);
            await vi.waitFor(() => expect(resourceRpc).toHaveBeenCalledWith(expect.objectContaining({
                method: RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO, payload: expect.objectContaining({ entryId: 'second' }),
            })));
        } finally { await screen.unmount(); }
    });

    it('explains a refused Guard Undo and leaves the receipt available', async () => {
        const lastAutomaticAction = { at: Date.now(), kind: 'stopped_session' as const,
            entryId: 'already-undone', undoable: true, facts: { rule: 'idle_sessions' as const } };
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle',
            machines: [machine('mine', { storageMode: 'plain', daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
                host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] }, lastAutomaticAction } } })] }];
        state.source = source([]);
        resourceRpc.mockImplementation(async ({ method }) => {
            if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO) {
                return { ok: false, errorCode: 'activity_entry_unavailable', error: 'activity_entry_unavailable' };
            }
            throw new Error(`Unexpected ${method}`);
        });
        vi.mocked(Modal.alert).mockClear();
        const screen = await renderPopover();
        const undo = `sidebar-machines-guard.${HOME}.mine.undo`;
        await screen.pressByTestIdAsync(undo);
        await vi.waitFor(() => expect(resourceRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO,
            payload: expect.objectContaining({ machineId: 'mine', entryId: 'already-undone' }),
        })));
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith('machineGuard.activity.title', 'errors.actionTargetUnavailable'));
        const button = screen.findByTestId(undo);
        expect(button).not.toBeNull();
        expect(button?.props.disabled).toBeFalsy();
    });

    it('names the popover by what needs a look and lists that machine first under Needs you, not again below', async () => {
        const resources = { v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 8, memoryTotalBytes: 2 ** 34, bootedAt: 1 },
            attention: { level: 'needs_you', reasons: [{ key: 'memory', level: 'needs_you', since: Date.now() - 60_000, metric: 'memory',
                kind: 'memory_pressure', pressure: 'critical', swapping: true }] } };
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle',
            machines: [machine('mine', { daemonState: { resources } as never }), machine('other')] }];
        const screen = await renderPopover();
        // The head has no title (round 3); the sentence stays the popover's accessible name.
        expect(screen.findAll(node => node.props?.testID === 'sidebar-machines-popover-content' && typeof node.props?.accessibilityLabel === 'string')[0]?.props.accessibilityLabel)
            .toContain('machineAttention.phrases.memoryCritical');
        expect(screen.findByTestId(`sidebar-machines-needs-you.${HOME}.mine`)).toBeTruthy();
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.mine`)).toBeNull();
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.other`)).toBeTruthy();
        await act(async () => { screen.findByTestId(`sidebar-machines-needs-you.${HOME}.mine.action`)!.props.onPress(); });
        expect(routerPush).toHaveBeenLastCalledWith(`/machines/mine?serverId=${HOME}&tab=processes&sort=memory`);
        await act(async () => { screen.findByTestId(`sidebar-machines-needs-you.${HOME}.mine.open`)!.props.onPress(); });
        expect(routerPush).toHaveBeenLastCalledWith(`/machines/mine?serverId=${HOME}`);
    });

    it('reads meters only for the open Needs you row: a folded row wakes on no summary publication until it opens', async () => {
        const resources = (cores: number) => ({ v: 1, vitals: { state: 'reporting' }, host: { logicalCores: cores, memoryTotalBytes: 2 ** 34, bootedAt: 1 },
            attention: { level: 'needs_you', reasons: [{ key: 'memory', level: 'needs_you', since: Date.now() - 60_000, metric: 'memory',
                kind: 'memory_pressure', pressure: 'critical', swapping: true }] } });
        const urgent = ['first', 'second', 'third', 'fourth'].map(id => machine(id, { daemonState: { resources: resources(8) } as never }));
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: urgent }];
        state.managed = {}; state.pools = []; state.source = source([]);
        let commits = 0;
        const screen = await renderPopover(undefined, () => { commits += 1; });
        await act(async () => {});
        const readings = () => screen.findAll(node => typeof node.props?.testID === 'string'
            && /^sidebar-machines-needs-you\..*\.readings$/.test(node.props.testID)).map(node => node.props.testID as string);
        const opened = new Set(readings());
        expect(opened.size).toBe(1);
        const folded = urgent.map(row => row.id).filter(id => !opened.has(`sidebar-machines-needs-you.${HOME}.${id}.readings`));
        expect(folded).toHaveLength(3);
        // Another surface reading a folded machine's summary publishes it; no folded row observes meters, so nothing wakes.
        resourceRpc.mockImplementation(async () => ({ state: 'reporting', sample: { v: 1, sampledAt: Date.now(), intervalMs: 15_000,
            cpu: { reported: false, reason: 'unavailable' }, memory: { reported: false, reason: 'unavailable' },
            disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] }, attention: { level: 'calm', reasons: [] } }));
        const summaryKey = (id: string) => ({ serverId: HOME, expectedAccountId: SCOPE.accountId, machineId: id, view: 'summary' as const });
        await act(async () => { await Promise.all(folded.map(id => machineResourceStore.read(summaryKey(id)))); });
        expect(folded.map(id => machineResourceStore.getState(summaryKey(id)).status)).toEqual(['ready', 'ready', 'ready']);
        const before = commits;
        act(() => { for (const id of folded) machineResourceStore.setPublishedHost(summaryKey(id), { logicalCores: 32, memoryTotalBytes: 2 ** 35, bootedAt: 2 }); });
        expect(folded.every(id => machineResourceStore.getState(summaryKey(id)).host?.logicalCores === 32)).toBe(true);
        expect(commits - before).toBe(0);
        // Opening a folded row draws its readings, with its Actions; folding it again puts the meters away.
        const header = `sidebar-machines-needs-you.${HOME}.${folded[0]}.header`;
        await act(async () => { screen.findAll(node => node.props?.testID === header && typeof node.props?.onPress === 'function')[0]!.props.onPress(); });
        expect(readings()).toContain(`sidebar-machines-needs-you.${HOME}.${folded[0]}.readings`);
        expect(screen.findByTestId(`sidebar-machines-needs-you.${HOME}.${folded[0]}.open`)).toBeTruthy();
        await act(async () => { screen.findAll(node => node.props?.testID === header && typeof node.props?.onPress === 'function')[0]!.props.onPress(); });
        expect(readings()).not.toContain(`sidebar-machines-needs-you.${HOME}.${folded[0]}.readings`);
        expect(new Set(readings())).toEqual(opened);
    });

    it('windows 40 attention rows inside a 400-Machine roster and restores disclosure after scrolling', async () => {
        const machines = attentionFleet();
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines }];
        state.source = source([]);
        const contentHeight = 400 * 64;
        const viewportHeight = 400;
        let originReads = 0;
        let attachments = 0;
        let shellReads = 0;
        let offset = 0;
        let height = contentHeight;
        const content = { getBoundingClientRect: () => {
            originReads++;
            return { left: 0, top: -offset, width: 360, height };
        } };
        const screen = await renderPopover({ createNodeMock: (element: { props?: { testID?: unknown } }) => {
            const testID = element.props?.testID;
            if (testID === 'sidebar-machines-list') return { getInnerViewRef: () => content, scrollTo() {} };
            if (testID === 'sidebar-machines-list.rows') return { getBoundingClientRect: () => {
                shellReads++;
                return { left: 0, top: -offset, width: 360, height };
            } };
            if (typeof testID !== 'string' || (!testID.startsWith('sidebar-machines-needs-you-window.')
                && !testID.startsWith('sidebar-machines-row-window.'))) return null;
            attachments++;
            const index = Number(/worker-(\d+)$/.exec(testID)?.[1]);
            return { getBoundingClientRect: () => {
                shellReads++;
                const top = index === 0 ? 32 : 32 + 160 + (index - 1) * 64 + (index > 1 ? height - contentHeight : 0);
                return { left: 0, top: top - offset, width: 360, height: index === 0 ? 160 : 64 };
            } };
        } });
        const attachReads = { origin: originReads, shells: shellReads };
        expect.soft(attachments, 'roster shells attached on open').toBeLessThan(30);
        originReads = 0; shellReads = 0;
        const list = screen.findAll(node => node.props?.testID === 'sidebar-machines-list' && typeof node.props?.onLayout === 'function')[0]!;
        await act(async () => {
            list.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height: viewportHeight } } });
            list.props.onContentSizeChange?.(360, contentHeight);
        });
        const layoutReads = { origin: originReads, shells: shellReads };
        const built = () => [...new Set(screen.findAll(node => typeof node.props?.testID === 'string'
            && node.props.testID.startsWith(`sidebar-machines-needs-you.${HOME}.worker-`) && node.props.testID.endsWith('.header')
            && typeof node.props?.onPress === 'function').map(node => node.props.testID as string))];
        const scroll = (y: number) => act(async () => {
            offset = y;
            list.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y },
                contentSize: { width: 360, height }, layoutMeasurement: { width: 360, height: viewportHeight } } });
        });
        const id = (index: number) => `sidebar-machines-needs-you.${HOME}.worker-${index}`;
        const drawnCells = () => screen.findAll(node => typeof node.type === 'string' && typeof node.props?.dataSet?.collectionRow === 'string');
        const physicalExtent = (grown: boolean) => {
            const root = screen.findAll(node => typeof node.type === 'string' && node.props.testID === 'sidebar-machines-list.rows')[0];
            return root?.children.reduce((extent, node) => {
                if (typeof node === 'string') return extent;
                if (node.props['aria-hidden'] === true) return extent + node.props.style.height;
                return extent + PAGE_ROW_TOUCH_MIN_HEIGHT_PX
                    + (grown && node.props.dataSet?.collectionRow === JSON.stringify([HOME, 'worker-1']) ? 80 : 0);
            }, 0);
        };
        const initialExtent = physicalExtent(false);
        expect(screen.getTextContent()).toContain('40');
        const initial = built();
        expect(drawnCells().length).toBeLessThan(30);
        expect(initial.length).toBeLessThan(24);
        expect(initial.slice(0, 3)).toEqual([`${id(0)}.header`, `${id(1)}.header`, `${id(2)}.header`]);
        expect(screen.findByTestId(`${id(0)}.readings`)).not.toBeNull();
        const second = screen.findAll(node => node.props?.testID === `${id(1)}.header` && typeof node.props?.onPress === 'function')[0]!;
        await act(async () => { second.props.onPress(); });
        expect(screen.findByTestId(`${id(1)}.open`)).not.toBeNull();
        originReads = 0; shellReads = 0;
        await act(async () => {
            const secondCell = drawnCells().find(cell => cell.props.dataSet.collectionRow === JSON.stringify([HOME, 'worker-1']));
            secondCell?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height: PAGE_ROW_TOUCH_MIN_HEIGHT_PX + 80 } } });
            height += 80;
            list.props.onContentSizeChange?.(360, height);
        });
        const expansionReads = { origin: originReads, shells: shellReads };
        originReads = 0; shellReads = 0;
        await scroll(80);
        const bucketReads = { origin: originReads, shells: shellReads };
        await scroll(36 * PAGE_ROW_TOUCH_MIN_HEIGHT_PX + 80);
        expect(built()).toContain(`${id(39)}.header`);
        expect(built()).not.toContain(`${id(1)}.header`);
        expect(screen.findByTestId(`${id(1)}.readings`)).toBeNull();
        await scroll(397 * PAGE_ROW_TOUCH_MIN_HEIGHT_PX + 80);
        // The normal section sorts by display name, so worker-99 is the logical tail.
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.worker-99`)).not.toBeNull();
        if (initialExtent !== undefined) expect(physicalExtent(true)).toBe(initialExtent + 80);
        await scroll(0);
        expect(screen.findByTestId(`${id(1)}.open`)).not.toBeNull();
        expect(screen.getTextContent()).toContain('40');
        await screen.pressByTestIdAsync(`${id(1)}.open`);
        expect(routerPush).toHaveBeenLastCalledWith(`/machines/worker-1?serverId=${HOME}`);
        expect.soft({ attachReads, layoutReads, bucketReads, expansionReads }).toEqual({
            attachReads: { origin: 1, shells: 1 },
            layoutReads: { origin: 1, shells: 1 },
            bucketReads: { origin: 0, shells: 0 },
            expansionReads: { origin: 1, shells: 1 },
        });
    });

    it('builds only the rows near its scrolled list for a census-sized fleet, and builds later rows as it scrolls', async () => {
        const census = Array.from({ length: 120 }, (_, index) => machine(`census-${index}`));
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: census }];
        state.managed = {};
        state.pools = [];
        // The DOM geometry boundary: each row's shell stands 60px under the one before it, in creation (list) order.
        let placed = 0;
        const content = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 360, height: 120 * 60 }) };
        const screen = await renderPopover({ createNodeMock: (element: { props?: { testID?: unknown } }) => {
            const testID = typeof element.props?.testID === 'string' ? element.props.testID : '';
            if (testID === 'sidebar-machines-list') return { getInnerViewRef: () => content, scrollTo() {} };
            if (testID.startsWith('sidebar-machines-row-window.')) {
                const top = 60 * placed++;
                return { getBoundingClientRect: () => ({ left: 0, top, width: 360, height: 60 }) };
            }
            return null;
        } });
        const list = screen.findAll(node => node.props?.testID === 'sidebar-machines-list' && typeof node.props?.onLayout === 'function')[0]!;
        await act(async () => { list.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 400 } } }); });
        await act(async () => { list.props.onContentSizeChange?.(360, 120 * 60); });
        await act(async () => {});
        const built = () => new Set(screen.findAll(node => typeof node.props?.testID === 'string'
            && node.props.testID.startsWith(`sidebar-machines-row.${HOME}.census-`) && typeof node.props?.onPress === 'function')
            .map(node => node.props.testID as string));
        // A data-sized roster never mounts every row: what is built is bounded by the list's viewport.
        const top = built();
        expect(top.size).toBeGreaterThan(0);
        expect(top.size).toBeLessThan(census.length / 3);
        // Scrolled far down, the rows there are built and the ones it left are put away (their height holds their place).
        await act(async () => { list.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 3000 },
            contentSize: { width: 360, height: 120 * 60 }, layoutMeasurement: { width: 360, height: 400 } } }); });
        await act(async () => {});
        const scrolled = built();
        expect(scrolled.size).toBeGreaterThan(0);
        expect(scrolled.size).toBeLessThan(census.length / 3);
        expect([...scrolled].some(id => !top.has(id))).toBe(true);
        expect([...top].some(id => !scrolled.has(id))).toBe(true);
    });

    it('has no All machines link with exactly one machine', async () => {
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: [machine('mine')] }];
        state.managed = {};
        const screen = await renderPopover();
        expect(screen.findByTestId(`sidebar-machines-row.${HOME}.mine`)).toBeTruthy();
        expect(screen.findByTestId('sidebar-machines-all')).toBeNull();
    });

    it('does not request Add paths for a populated popover or for a later inventory change', async () => {
        const machines = Array.from({ length: 100 }, (_, index) => machine(`fleet-${index}`));
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines }];
        state.managed = {};
        addPathDemand.mockClear();
        const screen = await renderPopover();
        expect(screen.findByTestId('sidebar-machines-add-machine')).not.toBeNull();
        expect(screen.findByTestId('sidebar-machines-add-pool')).not.toBeNull();
        const renamed = { ...machines[0]!, metadata: { ...machines[0]!.metadata!, displayName: 'Renamed' } };
        state.groups = [{ ...state.groups[0]!, machines: [renamed, ...machines.slice(1)] }];
        await publishMachineInventoryForTest(SCOPE, state.groups[0]!.machines);
        const { SidebarMachinesPopoverContent } = await import('./SidebarMachinesPopoverContent');
        await screen.update(<SidebarMachinesPopoverContent close={() => {}} maxHeight={520} />);
        expect(addPathDemand).toHaveBeenCalledTimes(0);
    });

    it('keeps an existing memberless Pool accessible alongside the empty machine invitation', async () => {
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: [] }];
        state.managed = {};
        state.pools = [{ pool: { ...pool.pool, members: [] },
            availability: { state: 'known', connectedCount: 0, enabledCount: 0 } }];
        const screen = await renderPopover();
        expect(screen.findByTestId('sidebar-machines-add-this-computer')).toBeTruthy();
        const poolRow = `settings.machinePools.row.${HOME}.${pool.pool.id}`;
        expect(screen.findByTestId(poolRow)).toBeTruthy();
        await screen.pressByTestIdAsync(poolRow);
        expect(routerPush).toHaveBeenLastCalledWith(`/settings/machines/pools/${pool.pool.id}?serverId=${HOME}`);
    });

    it('invites adding this computer when there is no machine', async () => {
        state.groups = [{ serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: [] }];
        state.managed = {};
        state.pools = [];
        const screen = await renderPopover();
        await screen.pressByTestIdAsync('sidebar-machines-add-this-computer');
        expect(routerPush).toHaveBeenLastCalledWith('/settings/machines/add?path=thisComputer');
        expect(screen.findByTestId('sidebar-machines-list')).toBeNull();
    });

    it('keeps CPU, memory and disk meters when the popover Network style changes', async () => {
        const { CapacityBar, StackedSeriesChart } = await import('@happier-dev/plugin-ui/presentation');
        const { uiMachineSummaryMetrics, uiMachineSummaryStyle } = storage.getState().localSettings;
        const sampledAt = Date.now();
        const line = [{ t: sampledAt - 15_000, y: 6 }, { t: sampledAt, y: 12 }];
        resourceRpc.mockResolvedValue({
            state: 'reporting',
            sample: { v: 1, sampledAt, intervalMs: 15_000, cpu: { reported: true, busyPct: 20 },
                memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
                disk: { reported: true, homeVolumeId: 'data', volumes: [{ id: 'data', label: 'Data', mount: '/', totalBytes: 100, availableBytes: 60 }] },
                network: { reported: true, rxBps: 12, txBps: 3 } },
            series5m: { cpu: [], memory: [], networkRx: line, networkTx: line },
        });
        await act(async () => storage.getState().applyLocalSettings({
            uiMachineSummaryMetrics: ['cpu', 'memory', 'disk', 'network'], uiMachineSummaryStyle: 'numbers',
        }));
        const screen = await renderPopover();
        try {
            await act(async () => machineResourceStore.read({ ...SCOPE, expectedAccountId: SCOPE.accountId, machineId: 'mine', view: 'summary' }));
            const row = () => screen.findByTestId(`sidebar-machines-row.${HOME}.mine.summary`)!;
            const meterValues = () => row().findAllByType(CapacityBar).map(meter => Math.round(meter.props.value! * 100));
            expect(meterValues()).toEqual([20, 20, 40]);
            expect(row().findAllByType(StackedSeriesChart)).toHaveLength(0);
            await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryStyle: 'sparklines' }));
            expect(meterValues()).toEqual([20, 20, 40]);
            expect(row().findAllByType(StackedSeriesChart)).toHaveLength(1);
        } finally {
            await screen.unmount();
            await act(async () => storage.getState().applyLocalSettings({ uiMachineSummaryMetrics, uiMachineSummaryStyle }));
        }
    });

    it('hands the row origin to an admitted Machine open and leaves none for Settings after Keep editing', async () => {
        const { clearActiveUnsavedChangesGuard, setActiveUnsavedChangesGuard } = await import('@/utils/navigation/runGuardedNavigation');
        const { clearMachineHeaderOrigin, machineHeaderOriginKey, takeMachineHeaderOrigin } = await import('@/components/machines/page/machineHeaderOrigin');
        const { MachineCollectionRail } = await import('@/components/settings/machines/collection/MachineCollectionList');
        const key = machineHeaderOriginKey({ serverId: HOME, machineId: 'shared' });
        const requestDecision = vi.fn<() => Promise<'keepEditing' | 'discard'>>()
            .mockResolvedValueOnce('keepEditing').mockResolvedValueOnce('discard');
        const guard = { tag: 'machines-popover-test', isDirtyRef: { current: true }, requestDecision };
        const popover = await renderPopover({ createNodeMock: () => ({
            getBoundingClientRect: () => ({ left: 8, top: 12, width: 24, height: 22 }),
            measureInWindow: (reply: (x: number, y: number, w: number, h: number) => void) => reply(8, 12, 24, 22),
        }) });
        const openPopoverRow = async () => {
            await act(async () => { popover.findByTestId(`sidebar-machines-row.${HOME}.shared`)!.props.onPress(); });
        };
        try {
            setActiveUnsavedChangesGuard(guard);
            await openPopoverRow();
            expect.soft(requestDecision).toHaveBeenCalledOnce();
            expect.soft(routerPush).not.toHaveBeenCalled();
            clearActiveUnsavedChangesGuard();
            const settings = await renderScreen(<MachineCollectionRail />);
            try {
                await settings.pressByTestIdAsync(`settings.machines.row.${HOME}.shared`);
                expect(routerPush).toHaveBeenLastCalledWith(`/settings/machines/shared?serverId=${HOME}`);
                expect(takeMachineHeaderOrigin(key)).toBeNull();
            } finally {
                await settings.unmount();
            }
            setActiveUnsavedChangesGuard(guard);
            await openPopoverRow();
            expect(requestDecision).toHaveBeenCalledTimes(2);
            expect(routerPush).toHaveBeenLastCalledWith(`/machines/shared?serverId=${HOME}`);
            expect(takeMachineHeaderOrigin(key)).not.toBeNull();
            expect(takeMachineHeaderOrigin(key)).toBeNull();
        } finally {
            clearActiveUnsavedChangesGuard();
            clearMachineHeaderOrigin();
        }
    });

    it('says a signed-out Home cannot be listed and offers its sign-in', async () => {
        state.groups = [
            { serverId: HOME, serverName: 'Home A', accountScope: SCOPE, status: 'idle', machines: [machine('mine')] },
            { serverId: 'acme', serverName: 'Acme', status: 'signedOut', machines: [] },
        ];
        state.managed = {};
        const screen = await renderPopover();
        expect(screen.findByTestId('sidebar-machines-signed-out.acme')).toBeTruthy();
        expect(screen.findByTestId('sidebar-machines-sign-in.acme')).toBeTruthy();
    });
});

it('issues zero full-fleet presence reads on open or reopen and still reflects pushed presence transitions', async () => {
    const previousState = storage.getState();
    const now = Date.now();
    const homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://popover-presence-cost.test', accountId: 'owner-a' }],
        route: request => {
            if (request.path !== '/v1/machines/read-batch') return undefined;
            const accountId = request.accountId ?? 'owner-a';
            return createMachineReadBatchResponseFixture(request.body, id => createPlainMachineRowFixture({
                id,
                accountId,
                machine: createMachineFixture({ id, active: false, activeAt: now, presenceProtocolVersion: 1 }),
            }));
        },
    });
    const home = homes.homes.a!;
    const accountScope = { serverId: home.id, accountId: 'owner-a' };
    const census = Array.from({ length: 128 }, (_, index) => machine(`fleet-${index}`, {
        active: index < 4,
        activeAt: index < 4 ? now : now - (index + 1) * 60_000,
        presenceProtocolVersion: 1,
    }));
    await publishMachineInventoryForTest(accountScope, census);
    const storedFleet = storage.getState().machineListByServerId[home.id] ?? [];
    state.groups = [{ serverId: home.id, serverName: 'Home A', accountScope, status: 'idle', machines: storedFleet }];
    state.managed = {};
    state.pools = [];
    state.source = source([]);
    const readBatches = () => homes.requests.filter(request => request.path === '/v1/machines/read-batch');
    const { SidebarMachinesPopoverContent } = await import('./SidebarMachinesPopoverContent');
    let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    try {
        // First open: must consume the pushed presence slice without re-reading the fleet.
        screen = await renderScreen(<SidebarMachinesPopoverContent close={() => {}} maxHeight={520} />);
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
        expect(readBatches()).toHaveLength(0);
        expect(screen.findByTestId('sidebar-machines-offline.toggle')?.props.accessibilityLabel).toContain('allMachines.offlineCount:124');

        // Real-change control: a pushed offline transition updates the open popover with zero reads.
        await act(async () => {
            storage.getState().applyMachineActivityUpdates(
                [{ id: 'fleet-0', active: false, activeAt: now + 5_000 }],
                { sourceServerId: home.id, sourceAccountId: 'owner-a' },
            );
        });
        expect(screen.findByTestId('sidebar-machines-offline.toggle')?.props.accessibilityLabel).toContain('allMachines.offlineCount:125');
        expect(readBatches()).toHaveLength(0);

        // Close and reopen: still zero fleet presence reads and retains the pushed offline transition.
        await screen.unmount();
        screen = await renderScreen(<SidebarMachinesPopoverContent close={() => {}} maxHeight={520} />);
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
        expect(readBatches()).toHaveLength(0);
        expect(screen.findByTestId('sidebar-machines-offline.toggle')?.props.accessibilityLabel).toContain('allMachines.offlineCount:125');
    } finally {
        await screen?.unmount();
        standardCleanup();
        machineResourceStore.reset();
        resourceRpc.mockReset();
        await homes.dispose();
        storage.setState(previousState);
    }
});
