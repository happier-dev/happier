import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Genuine third-party render boundary; these storage tests never render Markdown.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import {
    resetServerProfilesRuntimeForTests,
    setActiveServerId,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import type { Machine } from '@/sync/domains/state/storageTypes';
import {
    useActiveMachineFacts,
    useLaunchSelectionMachines,
    useMachineDisplaysByServerId,
    useMachineListByServerId,
    useMachineListForServer,
    useMachineListForServerSelection,
} from './hooks';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const initialStorageState = storage.getInitialState();

const HOME_A_PROFILE: ServerProfile = {
    id: 'home-a',
    name: 'Home A',
    serverUrl: 'https://home-a.test',
    serverIdentityId: 'srv_home_a',
    legacyServerIds: ['legacy-home-a'],
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: 1,
};

const HOME_B_PROFILE: ServerProfile = {
    id: 'home-b',
    name: 'Home B',
    serverUrl: 'https://home-b.test',
    serverIdentityId: 'srv_home_b',
    createdAt: 2,
    updatedAt: 2,
    lastUsedAt: 2,
};

let nextActivityMs = Date.now();

function makeMachine(
    id: string,
    displayName: string,
    active: boolean,
    overrides: Partial<Machine> = {},
): Machine {
    nextActivityMs += 1;
    const now = nextActivityMs;
    return createMachineFixture({
        id,
        presenceProtocolVersion: 1,
        seq: 1,
        active,
        activeAt: now,
        updatedAt: now,
        metadataVersion: 1,
        metadata: {
            host: `${id}.local`,
            platform: 'darwin',
            happyCliVersion: '1',
            happyHomeDir: '.happy',
            homeDir: '/home',
            displayName,
        },
        ...overrides,
    });
}

function seedHomeMachines(serverId: string, machines: Machine[]): void {
    storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
    storage.getState().markMachineListSettled(serverId);
}

function summarizeMachines(machines: readonly Machine[] | null | undefined): string {
    if (!machines) return '';
    return machines
        .map((machine) => `${machine.id}:${machine.metadata?.displayName ?? ''}:${readMachineActivity(machine).active ? 'on' : 'off'}`)
        .sort()
        .join('|');
}

function summarizeDisplays(displays: Readonly<Record<string, MachineDisplayRenderable>> | undefined): string {
    if (!displays) return '';
    return Object.values(displays)
        .map((display) => `${display.id}:${display.metadata?.displayName ?? ''}:${readMachineActivity(display).active ? 'on' : 'off'}`)
        .sort()
        .join('|');
}

// useMachineListForServerSelection evaluates synchronously during store.subscribe (set(published)),
// before applyMachines yields reconcileActivityUpdates, so its launch-list selector reads machine.active.
const selectMachineSummary = (machines: readonly Machine[]): string =>
    machines
        .map((machine) => `${machine.id}:${machine.metadata?.displayName ?? ''}:${machine.active ? 'on' : 'off'}`)
        .sort()
        .join('|');

function installDeliveryCounter() {
    let deliveries = 0;
    const origSubscribePaths = storageSubscriptions.subscribeStoragePaths;
    vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
        return origSubscribePaths(paths, (event) => {
            if (event.kind === 'state') {
                deliveries += 1;
            }
            listener(event);
        });
    });
    return {
        get count() {
            return deliveries;
        },
        reset() {
            deliveries = 0;
        },
    };
}

beforeEach(async () => {
    storage.setState(initialStorageState, true);
    await seedPersistedHomeProfilesForTests({
        profiles: [HOME_A_PROFILE, HOME_B_PROFILE],
        activeServerId: HOME_A_PROFILE.id,
    });
});

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    resetServerProfilesRuntimeForTests();
    storage.setState(initialStorageState, true);
});

describe('Home-scoped machine inventory hooks cost contracts (mounted React.Profiler + 4 controls)', () => {
    it('scopes useMachineListForServer, useMachineDisplaysByServerId, and useMachineListForServerSelection to exact Home keys with 0 foreign-Home/disabled deliveries and 4 controls', async () => {
        storage.setState({ profileScope: { serverId: 'srv_home_a', accountId: 'acct-a' } });
        // Seed Home A under its equivalent portable identity key while hooks address 'home-a'.
        const machineA1 = makeMachine('m-a1', 'Alpha', true);
        const machineB1 = makeMachine('m-b1', 'Beta', true);
        seedHomeMachines('srv_home_a', [machineA1]);
        seedHomeMachines('home-b', [machineB1]);

        const deliveryCounter = installDeliveryCounter();

        let serverListCommits = 0;
        let displaysCommits = 0;
        let selectionCommits = 0;
        let latestServerList: Machine[] | null = null;
        let latestDisplays: Readonly<Record<string, Record<string, MachineDisplayRenderable>>> = {};
        let latestSelection = '';

        let setServerId!: (next: string) => void;
        let setEnabled!: (next: boolean) => void;
        let setServerIds!: (next: readonly string[]) => void;
        let setSelectionServerId!: (next: string | null) => void;

        const ServerListProbe = React.memo(function ServerListProbe(props: Readonly<{ serverId: string; enabled: boolean }>) {
            latestServerList = useMachineListForServer(props.serverId, props.enabled);
            return null;
        });

        const DisplaysProbe = React.memo(function DisplaysProbe(props: Readonly<{ serverIds: readonly string[] }>) {
            latestDisplays = useMachineDisplaysByServerId(props.serverIds);
            return null;
        });

        const SelectionProbe = React.memo(function SelectionProbe(props: Readonly<{ serverId: string | null }>) {
            latestSelection = useMachineListForServerSelection(props.serverId, selectMachineSummary);
            return null;
        });

        function Harness() {
            const [serverId, updateServerId] = React.useState('home-a');
            const [enabled, updateEnabled] = React.useState(true);
            const [serverIds, updateServerIds] = React.useState<readonly string[]>(['home-a']);
            const [selectionServerId, updateSelectionServerId] = React.useState<string | null>('home-a');
            setServerId = updateServerId;
            setEnabled = updateEnabled;
            setServerIds = updateServerIds;
            setSelectionServerId = updateSelectionServerId;
            return (
                <>
                    <React.Profiler id="machine-list-for-server" onRender={() => { serverListCommits += 1; }}>
                        <ServerListProbe serverId={serverId} enabled={enabled} />
                    </React.Profiler>
                    <React.Profiler id="machine-displays-by-server" onRender={() => { displaysCommits += 1; }}>
                        <DisplaysProbe serverIds={serverIds} />
                    </React.Profiler>
                    <React.Profiler id="machine-list-for-server-selection" onRender={() => { selectionCommits += 1; }}>
                        <SelectionProbe serverId={selectionServerId} />
                    </React.Profiler>
                </>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            expect(summarizeMachines(latestServerList)).toBe('m-a1:Alpha:on');
            expect(summarizeDisplays(latestDisplays['home-a'])).toBe('m-a1:Alpha:on');
            expect(latestSelection).toBe('m-a1:Alpha:on');

            deliveryCounter.reset();
            serverListCommits = 0;
            displaysCommits = 0;
            selectionCommits = 0;

            // 1. Unrelated foreign-Home machineListByServerId churn -> 0 deliveries & 0 commits
            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    storage.getState().applyMachines([
                        makeMachine('m-b1', `Beta ${step}`, step % 2 === 0, {
                            seq: step + 1,
                            metadataVersion: step + 1,
                        }),
                    ], false, { sourceServerId: 'home-b' });
                });
            }
            expect(deliveryCounter.count).toBe(0);
            expect(serverListCommits).toBe(0);
            expect(displaysCommits).toBe(0);
            expect(selectionCommits).toBe(0);
            expect(summarizeMachines(latestServerList)).toBe('m-a1:Alpha:on');

            // 2. Positive control: same-Home machine add + rename + offline->online transition commits immediately
            const machineA2Offline = makeMachine('m-a2', 'Alpha Two', false, {
                createdAt: 2,
            });
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a1', 'Alpha Renamed', true, { seq: 2, metadataVersion: 2 }),
                    machineA2Offline,
                ], false, { sourceServerId: 'srv_home_a' });
            });
            expect(serverListCommits).toBeGreaterThan(0);
            expect(displaysCommits).toBeGreaterThan(0);
            expect(selectionCommits).toBeGreaterThan(0);
            expect(summarizeMachines(latestServerList)).toBe('m-a1:Alpha Renamed:on|m-a2:Alpha Two:off');
            expect(summarizeDisplays(latestDisplays['home-a'])).toBe('m-a1:Alpha Renamed:on|m-a2:Alpha Two:off');
            expect(latestSelection).toBe('m-a1:Alpha Renamed:on|m-a2:Alpha Two:off');

            serverListCommits = 0;
            displaysCommits = 0;
            selectionCommits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a2', 'Alpha Two', true, {
                        createdAt: 2,
                        seq: 3,
                    }),
                ], false, { sourceServerId: 'srv_home_a' });
            });
            expect(serverListCommits).toBeGreaterThan(0);
            expect(displaysCommits).toBeGreaterThan(0);
            expect(selectionCommits).toBeGreaterThan(0);
            expect(summarizeMachines(latestServerList)).toBe('m-a1:Alpha Renamed:on|m-a2:Alpha Two:on');
            expect(summarizeDisplays(latestDisplays['home-a'])).toBe('m-a1:Alpha Renamed:on|m-a2:Alpha Two:on');
            expect(latestSelection).toBe('m-a1:Alpha Renamed:on|m-a2:Alpha Two:on');

            // 3. Home switch + enabled toggle: switches cleanly, 0 wakes on retired Home, 0 wakes while disabled
            await act(async () => {
                setServerId('home-b');
                setServerIds(['home-b']);
                setSelectionServerId('home-b');
            });
            expect(summarizeMachines(latestServerList)).toBe('m-b1:Beta 15:off');
            expect(summarizeDisplays(latestDisplays['home-b'])).toBe('m-b1:Beta 15:off');
            expect(latestSelection).toBe('m-b1:Beta 15:off');

            deliveryCounter.reset();
            serverListCommits = 0;
            displaysCommits = 0;
            selectionCommits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().applyMachines([
                        makeMachine('m-a1', `Retired A ${step}`, true, { seq: 10 + step, metadataVersion: 10 + step }),
                    ], false, { sourceServerId: 'srv_home_a' });
                });
            }
            expect(deliveryCounter.count).toBe(0);
            expect(serverListCommits).toBe(0);
            expect(displaysCommits).toBe(0);
            expect(selectionCommits).toBe(0);

            await act(async () => {
                setEnabled(false);
                setServerIds([]);
                setSelectionServerId(null);
            });
            expect(latestServerList).toBeNull();
            expect(latestDisplays).toEqual({});
            expect(latestSelection).toBe('');

            deliveryCounter.reset();
            serverListCommits = 0;
            displaysCommits = 0;
            selectionCommits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.setState({ profileScope: { serverId: 'srv_home_b', accountId: `acct-disabled-${step}` } });
                    storage.getState().applyMachines([
                        makeMachine('m-b1', `Disabled B ${step}`, true, { seq: 30 + step, metadataVersion: 30 + step }),
                    ], false, { sourceServerId: 'home-b' });
                });
            }
            expect(deliveryCounter.count).toBe(0);
            expect(serverListCommits).toBe(0);
            expect(displaysCommits).toBe(0);
            expect(selectionCommits).toBe(0);

            await act(async () => {
                setEnabled(true);
                setServerIds(['home-b']);
                setSelectionServerId('home-b');
            });
            expect(summarizeMachines(latestServerList)).toBe('m-b1:Disabled B 5:on');
            expect(summarizeDisplays(latestDisplays['home-b'])).toBe('m-b1:Disabled B 5:on');
            expect(latestSelection).toBe('m-b1:Disabled B 5:on');

            // 4. Removal / re-seed recovery + 0 wakes on foreign-Home churn
            await act(async () => {
                seedHomeMachines('home-b', []);
            });
            expect(latestServerList).toEqual([]);
            expect(latestDisplays['home-b']).toEqual({});
            expect(latestSelection).toBe('');

            deliveryCounter.reset();
            serverListCommits = 0;
            displaysCommits = 0;
            selectionCommits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a1', 'Foreign After Clear', true, { seq: 50, metadataVersion: 50 }),
                ], false, { sourceServerId: 'srv_home_a' });
            });
            expect(deliveryCounter.count).toBe(0);
            expect(serverListCommits).toBe(0);
            expect(displaysCommits).toBe(0);
            expect(selectionCommits).toBe(0);

            await act(async () => {
                seedHomeMachines('home-b', [makeMachine('m-b-rec', 'Beta Recovered', true, { seq: 1 })]);
            });
            expect(serverListCommits).toBeGreaterThan(0);
            expect(displaysCommits).toBeGreaterThan(0);
            expect(selectionCommits).toBeGreaterThan(0);
            expect(summarizeMachines(latestServerList)).toBe('m-b-rec:Beta Recovered:on');
            expect(summarizeDisplays(latestDisplays['home-b'])).toBe('m-b-rec:Beta Recovered:on');
            expect(latestSelection).toBe('m-b-rec:Beta Recovered:on');
        } finally {
            await screen.unmount();
        }
    });

    it('scopes useActiveMachineFacts and useLaunchSelectionMachines to the active Home with 0 foreign-Home/disabled deliveries and 4 controls', async () => {
        storage.setState({ profileScope: { serverId: 'srv_home_a', accountId: 'acct-a' } });
        seedHomeMachines('srv_home_a', [makeMachine('m-a1', 'Active A', true)]);
        seedHomeMachines('home-b', [makeMachine('m-b1', 'Active B', true)]);

        const deliveryCounter = installDeliveryCounter();

        let factsCommits = 0;
        let launchCommits = 0;
        let latestFacts: Machine[] = [];
        let latestLaunch: Machine[] = [];
        let setEnabled!: (next: boolean) => void;

        const FactsProbe = React.memo(function FactsProbe(props: Readonly<{ enabled: boolean }>) {
            latestFacts = useActiveMachineFacts(props.enabled);
            return null;
        });

        const LaunchProbe = React.memo(function LaunchProbe(props: Readonly<{ enabled: boolean }>) {
            latestLaunch = useLaunchSelectionMachines(true, props.enabled);
            return null;
        });

        function Harness() {
            const [enabled, updateEnabled] = React.useState(true);
            setEnabled = updateEnabled;
            return (
                <>
                    <React.Profiler id="active-machine-facts" onRender={() => { factsCommits += 1; }}>
                        <FactsProbe enabled={enabled} />
                    </React.Profiler>
                    <React.Profiler id="launch-selection-machines" onRender={() => { launchCommits += 1; }}>
                        <LaunchProbe enabled={enabled} />
                    </React.Profiler>
                </>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            expect(summarizeMachines(latestFacts)).toBe('m-a1:Active A:on');
            expect(summarizeMachines(latestLaunch)).toBe('m-a1:Active A:on');

            deliveryCounter.reset();
            factsCommits = 0;
            launchCommits = 0;

            // 1. Foreign-Home machine churn -> 0 deliveries & 0 commits
            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    storage.getState().applyMachines([
                        makeMachine('m-b1', `Active B ${step}`, step % 2 === 0, {
                            seq: step + 1,
                            metadataVersion: step + 1,
                        }),
                    ], false, { sourceServerId: 'home-b' });
                });
            }
            expect(deliveryCounter.count).toBe(0);
            expect(factsCommits).toBe(0);
            expect(launchCommits).toBe(0);

            // 2. Positive same-Home add + rename + offline->online transition
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a1', 'Active A Renamed', true, { seq: 2, metadataVersion: 2 }),
                    makeMachine('m-a2', 'Active A Two', false, { createdAt: 2 }),
                ], false, { sourceServerId: 'srv_home_a' });
            });
            expect(factsCommits).toBeGreaterThan(0);
            expect(launchCommits).toBeGreaterThan(0);
            expect(summarizeMachines(latestFacts)).toBe('m-a1:Active A Renamed:on|m-a2:Active A Two:off');
            expect(summarizeMachines(latestLaunch)).toBe('m-a1:Active A Renamed:on|m-a2:Active A Two:off');

            factsCommits = 0;
            launchCommits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a2', 'Active A Two', true, {
                        createdAt: 2,
                        seq: 3,
                    }),
                ], false, { sourceServerId: 'srv_home_a' });
            });
            expect(factsCommits).toBeGreaterThan(0);
            expect(launchCommits).toBeGreaterThan(0);
            expect(summarizeMachines(latestFacts)).toBe('m-a1:Active A Renamed:on|m-a2:Active A Two:on');
            expect(summarizeMachines(latestLaunch)).toBe('m-a1:Active A Renamed:on|m-a2:Active A Two:on');

            // 3. Active-Home switch (home-a -> home-b) + enabled toggle
            await act(async () => {
                await setActiveServerId('home-b');
                storage.setState({ profileScope: { serverId: 'srv_home_b', accountId: 'acct-b' } });
            });
            expect(summarizeMachines(latestFacts)).toBe('m-b1:Active B 15:off');
            expect(summarizeMachines(latestLaunch)).toBe('m-b1:Active B 15:off');

            deliveryCounter.reset();
            factsCommits = 0;
            launchCommits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().applyMachines([
                        makeMachine('m-a1', `Retired Active A ${step}`, true, { seq: 20 + step, metadataVersion: 20 + step }),
                    ], false, { sourceServerId: 'srv_home_a' });
                });
            }
            expect(deliveryCounter.count).toBe(0);
            expect(factsCommits).toBe(0);
            expect(launchCommits).toBe(0);

            await act(async () => {
                setEnabled(false);
            });
            expect(latestFacts).toEqual([]);
            expect(latestLaunch).toEqual([]);

            deliveryCounter.reset();
            factsCommits = 0;
            launchCommits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.setState({ profileScope: { serverId: 'srv_home_b', accountId: `acct-b-disabled-${step}` } });
                    storage.getState().applyMachines([
                        makeMachine('m-b1', `Disabled Active B ${step}`, true, { seq: 30 + step, metadataVersion: 30 + step }),
                    ], false, { sourceServerId: 'home-b' });
                });
            }
            expect(deliveryCounter.count).toBe(0);
            expect(factsCommits).toBe(0);
            expect(launchCommits).toBe(0);

            await act(async () => {
                setEnabled(true);
            });
            expect(summarizeMachines(latestFacts)).toBe('m-b1:Disabled Active B 5:on');
            expect(summarizeMachines(latestLaunch)).toBe('m-b1:Disabled Active B 5:on');

            // 4. Removal / re-seed recovery + 0 wakes on foreign-Home churn
            await act(async () => {
                seedHomeMachines('home-b', []);
            });
            expect(latestFacts).toEqual([]);
            expect(latestLaunch).toEqual([]);

            deliveryCounter.reset();
            factsCommits = 0;
            launchCommits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a1', 'Foreign A While B Cleared', true, { seq: 40, metadataVersion: 40 }),
                ], false, { sourceServerId: 'srv_home_a' });
            });
            expect(deliveryCounter.count).toBe(0);
            expect(factsCommits).toBe(0);
            expect(launchCommits).toBe(0);

            await act(async () => {
                seedHomeMachines('home-b', [makeMachine('m-b-rec', 'Active B Recovered', true, { seq: 1 })]);
            });
            expect(factsCommits).toBeGreaterThan(0);
            expect(launchCommits).toBeGreaterThan(0);
            expect(summarizeMachines(latestFacts)).toBe('m-b-rec:Active B Recovered:on');
            expect(summarizeMachines(latestLaunch)).toBe('m-b-rec:Active B Recovered:on');
        } finally {
            await screen.unmount();
        }
    });

    it('keeps disabled useMachineListByServerId at 0 deliveries/commits across profileScope and machine churn, then toggles and recovers cleanly', async () => {
        storage.setState({ profileScope: { serverId: 'srv_home_a', accountId: 'acct-a' } });
        seedHomeMachines('srv_home_a', [makeMachine('m-a1', 'List A', true)]);
        seedHomeMachines('home-b', [makeMachine('m-b1', 'List B', true)]);

        const deliveryCounter = installDeliveryCounter();

        let commits = 0;
        let latestLists: Record<string, Machine[] | null> = {};
        let setEnabled!: (next: boolean) => void;

        const AllListsProbe = React.memo(function AllListsProbe(props: Readonly<{ enabled: boolean }>) {
            latestLists = useMachineListByServerId(true, 'facts', props.enabled);
            return null;
        });

        function Harness() {
            const [enabled, updateEnabled] = React.useState(false);
            setEnabled = updateEnabled;
            return (
                <React.Profiler id="machine-list-by-server-id" onRender={() => { commits += 1; }}>
                    <AllListsProbe enabled={enabled} />
                </React.Profiler>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            expect(latestLists).toEqual({});
            deliveryCounter.reset();
            commits = 0;

            // 1. Disabled hook -> 0 deliveries & 0 commits across profileScope and multi-Home machine churn
            for (let step = 1; step <= 6; step += 1) {
                await act(async () => {
                    storage.setState({ profileScope: { serverId: 'srv_home_a', accountId: `acct-churn-${step}` } });
                    storage.getState().applyMachines([
                        makeMachine('m-a1', `List A ${step}`, true, { seq: step + 1, metadataVersion: step + 1 }),
                    ], false, { sourceServerId: 'srv_home_a' });
                    storage.getState().applyMachines([
                        makeMachine('m-b1', `List B ${step}`, true, { seq: step + 1, metadataVersion: step + 1 }),
                    ], false, { sourceServerId: 'home-b' });
                });
            }
            expect(deliveryCounter.count).toBe(0);
            expect(commits).toBe(0);
            expect(latestLists).toEqual({});

            // 2 & 3. Enable -> sees current multi-Home lists + receives live updates -> disable detaches cleanly
            await act(async () => {
                setEnabled(true);
            });
            expect(summarizeMachines(latestLists['srv_home_a'])).toBe('m-a1:List A 6:on');
            expect(summarizeMachines(latestLists['srv_home_b'])).toBe('m-b1:List B 6:on');

            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-b1', 'List B Renamed', true, { seq: 20, metadataVersion: 20 }),
                ], false, { sourceServerId: 'home-b' });
            });
            expect(commits).toBeGreaterThan(0);
            expect(summarizeMachines(latestLists['srv_home_b'])).toBe('m-b1:List B Renamed:on');

            await act(async () => {
                setEnabled(false);
            });
            expect(latestLists).toEqual({});
            deliveryCounter.reset();
            commits = 0;
            await act(async () => {
                storage.setState({ profileScope: { serverId: 'srv_home_b', accountId: 'acct-re-disabled' } });
                storage.getState().applyMachines([
                    makeMachine('m-b1', 'List B Ignored', true, { seq: 21, metadataVersion: 21 }),
                ], false, { sourceServerId: 'home-b' });
            });
            expect(deliveryCounter.count).toBe(0);
            expect(commits).toBe(0);

            // 4. Removal / re-seed recovery while enabled
            await act(async () => {
                setEnabled(true);
            });
            await act(async () => {
                seedHomeMachines('home-b', []);
            });
            expect(latestLists['srv_home_b']).toEqual([]);

            commits = 0;
            await act(async () => {
                seedHomeMachines('home-b', [makeMachine('m-b-rec', 'List B Recovered', true, { seq: 1 })]);
            });
            expect(commits).toBeGreaterThan(0);
            expect(summarizeMachines(latestLists['srv_home_b'])).toBe('m-b-rec:List B Recovered:on');
        } finally {
            await screen.unmount();
        }
    });
});
