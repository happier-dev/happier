import { createDeploymentEnvironmentCollectionV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import type { InstalledAppRow } from '@/components/store/catalog/storeKinds';
import { fleetRolloutCandidates, readFleetUpdatesRow } from '@/components/machines/updates/machineFleetUpdates';
import { buildStoreUpdates } from '@/components/store/updates/storeUpdatesModel';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

import type { MachineCapabilitiesSnapshot } from '@/hooks/server/useMachineCapabilitiesCache';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { projectMachineAgent } from '@/agents/machineAgents/machineAgentModel';
import { clearMachineRequestReachabilityForTest, recordMachineRequestFailed, recordMachineRequestSucceeded, resolveMachineFleetPresence } from '@/sync/domains/machines/reachability/machineReachability';
import { describeUpdatesGroupRow, partitionUncheckedItems, partitionUpdatesPageGroups } from '@/components/updates/describeUpdatesGroupRow';
import { describeUpdateItem } from '@/components/updates/describeUpdateItem';

import { buildMachineUpdateGroups, buildMachineUpdateSummaryFacts, readUpdatableInstallables } from './buildMachineUpdateGroups';
import { buildUpdatesSummary } from './items/buildUpdatesSummary';
import type { UpdateItem } from './items/updateItem';

function machine(id: string, metadata: Partial<NonNullable<Machine['metadata']>> = {}): Machine {
    const row = {
        id,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: Date.now(),
        metadata: {
            host: id,
            platform: 'darwin',
            happyCliVersion: '0.2.12',
            happyHomeDir: '/h/.happier',
            homeDir: '/h',
            ...metadata,
        },
    } as Machine;
    publishMachineActivityForTest([row]);
    return row;
}

const NO_RUNS = new Map();

describe('Machine Updates projections', () => {
    beforeEach(clearMachineRequestReachabilityForTest);

    it.each([
        { phase: 'required', status: 'required', state: 'required', action: { kind: 'run', verb: 'update' } },
        { phase: 'ready', status: 'ready', state: 'ready', action: { kind: 'run', verb: 'restart' } },
        { phase: 'failed', status: 'failed', state: 'failed', action: { kind: 'run', verb: 'retry' } },
        { phase: 'none', status: 'offline', state: 'upToDate', action: { kind: 'none' } },
        { phase: 'none', status: 'unchecked', state: 'upToDate', action: { kind: 'none' } },
        { phase: 'completed', status: 'unchecked', state: 'upToDate', action: { kind: 'none' } },
    ] as const)('shows $phase / $status in the closed pill and the detail summary', ({ phase, status, state, action }) => {
        const accountScope = { serverId: 'home-a', accountId: 'updates-account' };
        const row = { ...machine('mini'), active: status === 'unchecked', activeAt: status === 'unchecked' ? Date.now() : 0 };
        publishMachineActivityForTest([row]);
        const fleetPresence = resolveMachineFleetPresence(accountScope, row);
        const appItem: UpdateItem = { id: 'app', subject: { kind: 'app' }, machineId: null, title: 'This app',
            state, action, currentVersion: '1.0.0', latestVersion: '1.1.0', progressPercent: null, step: null,
            managedBy: 'happier', failure: null, skipped: false };
        const params = { thisMachineId: null, thisComputerItem: null, runs: NO_RUNS,
            machineAgents: new Map(), snapshots: new Map(), installables: [] };
        const completions = phase === 'completed' ? new Map([['mini:happier-cli', 'done' as const]]) : new Map();
        const detail = buildMachineUpdateGroups({ ...params, accountScope, machines: [row] });
        const closed = buildMachineUpdateSummaryFacts({ ...params, appItem, machineFacts: [{ id: row.id,
            metadataPresent: true, happyCliVersion: '0.2.12', platform: 'darwin', cliUpdate: null, guestCli: null,
            online: fleetPresence.online, fleetPresence, executionEligible: fleetPresence.online === true,
        }] });
        const summary = buildUpdatesSummary(closed.items, completions, closed);
        expect(summary).toMatchObject({ phase, status });
        expect(summary).toEqual(buildUpdatesSummary([appItem, ...detail.groups.flatMap(group => group.items)], completions, detail));
    });

    it('places the same reported Store app update on its runtime Machine and in Store Updates', () => {
        const detail = createDeploymentEnvironmentCollectionV1();
        const native = detail.items[0]!;
        const row: InstalledAppRow = { kind: 'app', key: 'app:environment', scope: { serverId: 'home-a', accountId: 'updates-account' },
            native: { ...native, chip: null, runtimeTargetLink: createDeploymentTargetLinkHeaderV1() }, home: '/environment', projectKeys: null };
        const store = buildStoreUpdates([row], [{ kind: 'app', key: native.environment.id,
            upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0' } } }]);
        const params = { accountScope: row.scope, machines: [machine('machine-a'), machine('other')], thisMachineId: null,
            thisComputerItem: null, runs: NO_RUNS, machineAgents: new Map(), snapshots: new Map(), installables: [], storeUpdates: store };
        const built = buildMachineUpdateGroups({ ...params, enrolledOnly: true, storeInventoryPartial: true });
        expect(built.groups.find(group => group.machineId === 'machine-a')?.storeItems).toEqual(store.sections[0]!.entries);
        expect(built.groups.find(group => group.machineId === 'machine-a')?.storeItems?.[0]).toBe(store.sections[0]!.entries[0]);
        expect(built.groups.find(group => group.machineId === 'other')?.storeItems).toEqual([]);
        const rows = params.machines.map(({ id }) => readFleetUpdatesRow({
            machineId: id, name: id, installationId: null, online: true, platform: 'linux',
        }, undefined, built.groups.find(group => group.machineId === id)?.appsAndTools?.summary));
        expect(rows.map(row => row.appsAndTools)).toEqual([
            { count: 1, partial: true }, { count: 0, partial: true },
        ]);
        expect(fleetRolloutCandidates(rows, 'all')).toEqual([]);
        expect(buildMachineUpdateGroups({ ...params, storeUpdates: buildStoreUpdates([row], []) })
            .groups.every(group => group.storeItems?.length === 0)).toBe(true);
    });

    it('keeps a managed guest CLI visible with its missing release reason instead of Nothing to update', () => {
        const guest = machine('d4bfcc61', { platform: 'linux', happyCliVersion: '0.2.10', cliUpdate: {
            currentVersion: '0.2.10', latestVersion: null, channel: 'stable', installSource: 'managed',
            updateCommand: 'happier self update', canUpdateRemotely: true, lastUpdate: null,
        } });
        const params = { accountScope: { serverId: 'home-a', accountId: 'updates-account' }, machines: [guest],
            thisMachineId: null, thisComputerItem: null, runs: NO_RUNS,
            machineAgents: new Map([[guest.id, ['claude', 'codex'].map(agentId => projectMachineAgent({
                agentId, title: agentId, facts: null, checking: false, stale: false, connectedServices: [], job: null,
            }))]]), snapshots: new Map(), installables: [] };
        const built = buildMachineUpdateGroups(params);
        const item = built.groups[0]!.items[0]!;
        expect(item).toMatchObject({ subject: { kind: 'happier-cli' }, currentVersion: '0.2.10',
            managedBy: 'happier', state: 'unknown', action: { kind: 'run', verb: 'update' }, failure: { kind: 'latestUnknown' } });
        expect(partitionUpdatesPageGroups(built.groups)).toMatchObject({ sections: built.groups, quiet: [] });
        expect(partitionUncheckedItems(built.groups[0]!.items).rows).toContain(item);
        expect(describeUpdateItem(item)).toMatchObject({ actionLabel: 'updates.action.update' });
        expect(describeUpdateItem(item).subtitle).toContain('updates.row.latestUnknown');
        const updatedGuest = machine(guest.id, {
            ...guest.metadata!, cliUpdate: { ...guest.metadata!.cliUpdate!, latestVersion: '0.2.20' },
        });
        const answered = buildMachineUpdateGroups({ ...params, machines: [updatedGuest] });
        expect(answered.groups[0]!.items[0]).toMatchObject({ state: 'available', action: { kind: 'run', verb: 'update' } });
    });

    it.each([
        ['the same Happier', { folder: 'a' }, 'upToDate', 'none'],
        ['another build of the same version', { folder: 'b' }, 'available', 'run'],
        ['an older version', { folder: 'b', version: '0.2.9' }, 'available', 'run'],
        ['a newer version', { folder: 'b', version: '0.4.0' }, 'upToDate', 'none'],
        ['a Happier that a person put there', { path: '/srv/happier/apps/cli' }, 'unknown', 'run'],
        ['another build, on a computer that Happier did not make', { folder: 'b', own: true }, 'unknown', 'run'],
    ] as const)('compares a computer that Happier made with its Home, without a release check: %s', (_name, options, state, action) => {
        const { folder, version = '0.3.0', path, own } = { folder: undefined, path: undefined, own: false, version: undefined, ...options };
        const accountScope = { serverId: 'home-a', accountId: 'updates-account' };
        const happyLibDir = path ?? `/root/.happier/cli-dev/versions/local-${folder!.repeat(64)}`;
        const guest: Machine = { ...machine('cloud', { platform: 'linux', arch: 'x64', happyCliVersion: version, happyLibDir, cliUpdate: {
            currentVersion: version, latestVersion: null, channel: 'dev', installSource: 'managed',
            updateCommand: 'hdev self update', canUpdateRemotely: true, lastUpdate: null,
        } }), managedMachineRef: own ? null : { homeId: 'home-a', managedId: 'managed-1' } };
        const params = { thisMachineId: null, thisComputerItem: null, runs: NO_RUNS, machineAgents: new Map(), snapshots: new Map(), installables: [],
            home: { version: '0.3.0', guestCli: { source: 'home-payload' as const, line: '0.3', channel: 'publicdev' as const, payloads: [
                { target: { os: 'linux' as const, arch: 'x64' as const }, sha256: 'a'.repeat(64), url: '/v1/runtime/guest-cli/payloads/a' }] } } };
        const item = buildMachineUpdateGroups({ ...params, accountScope, machines: [guest] }).groups[0]!.items[0]!;
        expect(item).toMatchObject({ state, action: { kind: action } });
        const { subtitle } = describeUpdateItem(item);
        expect(subtitle.includes('updates.row.latestUnknown')).toBe(state === 'unknown');
        // Two builds with the same number still say what the button is for.
        if (state === 'available') expect(subtitle).toContain(version === '0.3.0' ? 'updates.row.webNewBuild' : 'updates.row.versionChange');
        // The closed pill says the same.
        const fleetPresence = resolveMachineFleetPresence(accountScope, guest);
        const closed = buildMachineUpdateSummaryFacts({ ...params, appItem: { ...item, id: 'app' }, machineFacts: [{ id: guest.id, metadataPresent: true,
            platform: 'linux', happyCliVersion: version, cliUpdate: guest.metadata!.cliUpdate!, guestCli: own ? null : { arch: 'x64', happyLibDir },
            online: fleetPresence.online, fleetPresence, executionEligible: true }] });
        expect(closed.items[1]).toMatchObject({ state, action: { kind: action } });
    });

    it('retains unknown update facts before the Account scope is available without claiming offline or admitting updates', () => {
        const scope = { serverId: 'home-a', accountId: 'updates-account' };
        const studio = machine('studio');
        const params = { accountScope: null, machines: [studio], thisMachineId: null, thisComputerItem: null,
            runs: NO_RUNS, machineAgents: new Map(), snapshots: new Map() };
        const unknown = buildMachineUpdateGroups(params);
        expect(partitionUpdatesPageGroups(unknown.groups).offline).toHaveLength(0);
        expect(describeUpdatesGroupRow(unknown.groups[0]!)).toMatchObject({
            status: 'updates.settingsSubtitle.unknown', tone: 'neutral', action: null,
        });
        expect(unknown.groups[0]?.items[0]).toMatchObject({ currentVersion: '0.2.12', action: { kind: 'none' } });
        expect(buildUpdatesSummary(unknown.groups.flatMap(group => group.items)).status).not.toBe('offline');
        const offlineMachine = { ...studio, active: false, activeAt: Date.now() - 120_000 };
        publishMachineActivityForTest([offlineMachine]);
        const offline = buildMachineUpdateGroups({ ...params, accountScope: scope, machines: [offlineMachine] });
        expect(partitionUpdatesPageGroups(offline.groups).offline).toHaveLength(1);
    });

    it('keeps historical Machines visible without adding them to the current fleet offline count', () => {
        const current = { ...machine('current'), active: false, activeAt: 0 };
        const previous = { ...machine('previous'), active: false, activeAt: 0, replacedByMachineId: 'current' };
        publishMachineActivityForTest([current, previous]);
        const built = buildMachineUpdateGroups({ accountScope: { serverId: 'home-a', accountId: 'updates-account' },
            machines: [current, previous], thisMachineId: null, thisComputerItem: null,
            runs: NO_RUNS, machineAgents: new Map(), snapshots: new Map() });
        const parts = partitionUpdatesPageGroups(built.groups);
        expect(built.groups).toHaveLength(2);
        expect(parts.offline.map(group => group.machineId)).toEqual(['current']);
        expect(parts.sections.map(group => group.machineId)).toEqual(['previous']);
    });

    it('counts a current offline Machine while its display metadata is unavailable', () => {
        const locked = { ...machine('locked'), active: false, activeAt: 0, metadata: null,
            availability: { kind: 'locked' as const, reason: 'decryption_failed' as const } };
        publishMachineActivityForTest([locked]);
        const built = buildMachineUpdateGroups({ accountScope: { serverId: 'home-a', accountId: 'updates-account' },
            machines: [locked], thisMachineId: null, thisComputerItem: null,
            runs: NO_RUNS, machineAgents: new Map(), snapshots: new Map() });
        expect(partitionUpdatesPageGroups(built.groups).offline.map(group => group.machineId)).toEqual(['locked']);
        expect(built.groups[0]?.items.every(item => item.action.kind === 'none')).toBe(true);
    });

    it('retains update facts and pending runs while failed requests prevent actions, scoped to their Home', () => {
        const studio = machine('studio', {
            cliUpdate: {
                currentVersion: '0.2.12', latestVersion: '0.2.13', channel: 'stable', installSource: 'managed',
                updateCommand: 'happier self update', canUpdateRemotely: true, lastUpdate: null,
            },
        });
        const params = {
            accountScope: { serverId: 'home-a', accountId: 'updates-account' }, machines: [studio], thisMachineId: null, thisComputerItem: null,
            runs: NO_RUNS, machineAgents: new Map(), snapshots: new Map(),
        };
        recordMachineRequestFailed({ serverId: 'home-b', accountId: 'updates-account', machineId: studio.id, observedAtMs: 1 });
        expect(buildMachineUpdateGroups(params).groups[0]?.items[0]?.action.kind).toBe('run');
        recordMachineRequestFailed({ serverId: 'home-a', accountId: 'updates-account', machineId: studio.id, observedAtMs: 2 });
        const unavailable = buildMachineUpdateGroups(params);
        expect(unavailable.groups[0]).toMatchObject({ machineId: 'studio', online: false, items: [{
            id: 'studio:happier-cli', currentVersion: '0.2.12', latestVersion: '0.2.13', action: { kind: 'none' },
        }] });
        expect(unavailable.uncheckedMachineCount).toBe(0);
        const pendingRuns = new Map([['studio:happier-cli', { status: 'accepted' as const, baseline: '' }]]);
        expect(buildMachineUpdateGroups({ ...params, runs: pendingRuns }).groups[0]?.items).toHaveLength(1);
        expect(pendingRuns.get('studio:happier-cli')).toEqual({ status: 'accepted', baseline: '' });
        recordMachineRequestSucceeded({ serverId: 'home-a', accountId: 'updates-account', machineId: studio.id, observedAtMs: 3 });
        expect(buildMachineUpdateGroups(params).groups[0]?.items[0]?.action.kind).toBe('run');
    });

    it.each([
        { replacedByMachineId: 'replacement' },
        { availability: { kind: 'locked' as const, reason: 'decryption_failed' as const } },
    ])('retains a non-selectable machine inventory without offering execution: %j', (unavailable) => {
        const studio = { ...machine('studio', {
            cliUpdate: {
                currentVersion: '0.2.12', latestVersion: '0.2.13', channel: 'stable', installSource: 'managed',
                updateCommand: 'happier self update', canUpdateRemotely: true, lastUpdate: null,
            },
        }), ...unavailable };
        const params = {
            accountScope: { serverId: 'home-a', accountId: 'updates-account' }, machines: [studio], thisMachineId: null, thisComputerItem: null,
            runs: NO_RUNS, machineAgents: new Map(), snapshots: new Map(),
        };
        const { groups, uncheckedMachineCount } = buildMachineUpdateGroups(params);
        expect(groups).toHaveLength(1);
        expect(groups[0]).toMatchObject({ online: true, items: [{
            currentVersion: '0.2.12', latestVersion: '0.2.13', action: { kind: 'none' },
        }] });
        expect(uncheckedMachineCount).toBe(0);
    });

    it('tells two machines with the same name apart, as every other machine list does', () => {
        const first = machine('f98b1234', { host: 'lima-happier-fresh' });
        const second = { ...machine('b8fe5678', { host: 'lima-happier-fresh' }), active: false } as Machine;
        publishMachineActivityForTest([second]);
        const { groups } = buildMachineUpdateGroups({ accountScope: { serverId: "home-a", accountId: "updates-account" },
            machines: [first, second],
            thisMachineId: null,
            thisComputerItem: null,
            runs: NO_RUNS,
            machineAgents: new Map(), snapshots: new Map(),
        });
        const names = groups.filter((group) => group.kind === 'machine').map((group) => group.machineName);
        expect(new Set(names).size).toBe(2);
    });

    it('carries when an offline machine was last seen, from the machine itself', () => {
        const studio = { ...machine('studio'), active: false, activeAt: 1_700_000_000_000 } as Machine;
        publishMachineActivityForTest([studio]);
        const { groups } = buildMachineUpdateGroups({ accountScope: { serverId: "home-a", accountId: "updates-account" },
            machines: [studio],
            thisMachineId: null,
            thisComputerItem: null,
            runs: NO_RUNS,
            machineAgents: new Map(), snapshots: new Map(),
        });
        expect(groups.find((group) => group.machineId === 'studio')).toMatchObject({ lastSeenAt: 1_700_000_000_000 });
    });

    it('counts a remote CLI update from machine metadata alone, before Updates was ever opened (K5)', () => {
        const studio = machine('studio', {
            cliUpdate: {
                currentVersion: '0.2.12',
                latestVersion: '0.2.13',
                channel: 'stable',
                installSource: 'managed',
                updateCommand: 'happier self update',
                canUpdateRemotely: true,
                lastUpdate: null,
            },
        });
        // No capability detect cached for that machine yet: its `tool.systemTasks` kinds are unknown.
        const { groups } = buildMachineUpdateGroups({ accountScope: { serverId: "home-a", accountId: "updates-account" },
            machines: [studio],
            thisMachineId: null,
            thisComputerItem: null,
            runs: NO_RUNS,
            machineAgents: new Map(), snapshots: new Map(),
        });
        expect(buildUpdatesSummary(groups.flatMap((group) => group.items))).toMatchObject({ actionableCount: 1, phase: 'available' });
    });

    it('does not offer the remote update once the daemon is known not to list cli.update.v1', () => {
        const studio = machine('studio', {
            cliUpdate: {
                currentVersion: '0.2.12', latestVersion: '0.2.13', channel: 'stable', installSource: 'managed',
                updateCommand: 'happier self update', canUpdateRemotely: true, lastUpdate: null,
            },
        });
        const snapshot: MachineCapabilitiesSnapshot = {
            response: { protocolVersion: 1, results: { 'tool.systemTasks': { ok: true, checkedAt: 1, data: { kinds: ['relay.runtime.status.v1'] } } } },
        };
        const { groups } = buildMachineUpdateGroups({ accountScope: { serverId: "home-a", accountId: "updates-account" },
            machines: [studio], thisMachineId: null, thisComputerItem: null, runs: NO_RUNS, machineAgents: new Map(), snapshots: new Map([['studio', snapshot]]),
        });
        expect(buildUpdatesSummary(groups.flatMap((group) => group.items)).actionableCount).toBe(0);
    });

    it('counts an agent CLI update from the canonical inventory rather than raw capability data, on this computer too', () => {
        const snapshot: MachineCapabilitiesSnapshot = {
            response: {
                protocolVersion: 1,
                results: {
                    'cli.claude': {
                        ok: true,
                        checkedAt: 1,
                        data: { available: true, version: '2.1.3', latestVersion: '2.1.4', installSource: 'managed', updateSupported: true, updateCommand: null },
                    },
                },
            },
        };
        const { groups } = buildMachineUpdateGroups({ accountScope: { serverId: "home-a", accountId: "updates-account" },
            machines: [machine('laptop')],
            thisMachineId: 'laptop',
            thisComputerItem: null,
            runs: NO_RUNS,
            machineAgents: new Map([['laptop', [projectMachineAgent({
                agentId: 'claude', title: 'Claude Code', checking: false, stale: false, connectedServices: [], job: null,
                facts: {
                    agentId: 'claude', title: 'Claude Code',
                    installed: true, version: '2.1.4', latestVersion: '2.1.4', update: { supported: true, command: null },
                    signIn: { status: 'signedIn', loginSupport: 'login_terminal' },
                    platform: { supported: true },
                    install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
                    dependencies: [],
                },
            })]]]),
            snapshots: new Map([['laptop', snapshot]]),
        });
        expect(groups.map((group) => group.kind)).toEqual(['thisComputer']);
        expect(buildUpdatesSummary(groups.flatMap((group) => group.items))).toMatchObject({ actionableCount: 0 });
        expect(groups[0]?.items.find((item) => item.subject.kind === 'agent-cli')).toMatchObject({ state: 'upToDate', currentVersion: '2.1.4' });
    });

    it('an online machine whose tools were never checked is "not checked", never "up to date"', () => {
        const { groups, uncheckedMachineCount } = buildMachineUpdateGroups({ accountScope: { serverId: "home-a", accountId: "updates-account" },
            machines: [machine('laptop'), machine('studio')],
            thisMachineId: 'laptop',
            thisComputerItem: null,
            runs: NO_RUNS,
            machineAgents: new Map(), snapshots: new Map(),
        });
        expect(uncheckedMachineCount).toBe(2);
        const summary = buildUpdatesSummary(groups.flatMap((group) => group.items), new Map(), { uncheckedMachineCount });
        expect(summary).toMatchObject({ phase: 'none', status: 'unchecked', visible: false });
    });

    it('an agent whose probe errored reads "Couldn\'t check", never up to date', () => {
        const snapshot: MachineCapabilitiesSnapshot = {
            response: { protocolVersion: 1, results: { 'cli.claude': { ok: false, checkedAt: 1, error: { message: 'probe failed' } } } },
        };
        const { groups } = buildMachineUpdateGroups({ accountScope: { serverId: "home-a", accountId: "updates-account" },
            machines: [machine('laptop')], thisMachineId: 'laptop', thisComputerItem: null, runs: NO_RUNS,
            machineAgents: new Map([['laptop', [projectMachineAgent({ agentId: 'claude', title: 'Claude Code', facts: null, checking: false, stale: true, connectedServices: [], job: null })]]]),
            snapshots: new Map([['laptop', snapshot]]),
        });
        const claude = groups.flatMap((group) => group.items).find((item) => item.id === 'laptop:agent:claude');
        expect(claude).toMatchObject({ state: 'unknown', failure: { kind: 'latestUnknown' }, action: { kind: 'none' } });
        expect(buildUpdatesSummary(groups.flatMap((group) => group.items)).status).toBe('unknown');
    });

    it('a machine that answered only part of the update-facts request stays "not checked"', () => {
        const snapshot: MachineCapabilitiesSnapshot = {
            response: {
                protocolVersion: 1,
                results: {
                    'cli.claude': {
                        ok: true,
                        checkedAt: 1,
                        data: { available: true, version: '2.1.4', latestVersion: '2.1.4', installSource: 'managed', updateSupported: true, updateCommand: null },
                    },
                },
            },
        };
        const { uncheckedMachineCount } = buildMachineUpdateGroups({ accountScope: { serverId: "home-a", accountId: "updates-account" },
            machines: [machine('laptop')], thisMachineId: 'laptop', thisComputerItem: null, runs: NO_RUNS, machineAgents: new Map(), snapshots: new Map([['laptop', snapshot]]),
        });
        expect(uncheckedMachineCount).toBe(1);
    });

    it('a helper whose probe errored reads "Couldn\'t check" instead of vanishing', () => {
        const helper = readUpdatableInstallables()[0];
        expect(helper).toBeDefined();
        const snapshot: MachineCapabilitiesSnapshot = {
            response: { protocolVersion: 1, results: { [helper.capabilityId]: { ok: false, checkedAt: 1, error: { message: 'probe failed' } } } },
        };
        const { groups } = buildMachineUpdateGroups({ accountScope: { serverId: "home-a", accountId: "updates-account" },
            machines: [machine('laptop')], thisMachineId: 'laptop', thisComputerItem: null, runs: NO_RUNS, machineAgents: new Map(), snapshots: new Map([['laptop', snapshot]]),
        });
        const row = groups.flatMap((group) => group.items).find((item) => item.id === `laptop:installable:${helper.key}`);
        expect(row).toMatchObject({ state: 'unknown', failure: { kind: 'latestUnknown' }, action: { kind: 'none' } });
    });

    it('reports when the machines\' update facts were last checked (the header\'s "Checked …" line)', () => {
        const at = (checkedAt: number): MachineCapabilitiesSnapshot => ({
            response: { protocolVersion: 1, results: { 'tool.systemTasks': { ok: true, checkedAt, data: { kinds: [] } } } },
        });
        const { checkedAt } = buildMachineUpdateGroups({ accountScope: { serverId: "home-a", accountId: "updates-account" },
            machines: [machine('laptop'), machine('studio')], thisMachineId: 'laptop', thisComputerItem: null, runs: NO_RUNS,
            machineAgents: new Map(), snapshots: new Map([['laptop', at(1_000)], ['studio', at(5_000)]]),
        });
        expect(checkedAt).toBe(5_000);
    });
});
