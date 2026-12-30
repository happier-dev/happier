import { isMachineVisibleForSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { afterEach, describe, expect, it } from 'vitest';

import type { Machine } from '@/sync/domains/state/storageTypes';
import { ManagedMachinePublicFullV1Schema, ManagedOpaquePresetMachineV1Schema, type ManagedMachinePublicFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { getMachineDisplayName, resolveMachineDisplayNameParts } from '@/utils/sessions/machineDisplayNames';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { answerHomeProvidedComputer, openHomeProvidedComputer } from '@/dev/testkit/fixtures/homeProvidedComputerFixture';
import { openManagedMachineReadSnapshotsAtCustody } from '@/sync/ops/machines/machinePresetCollectionClient';
import { t } from '@/text';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { clearMachineRequestReachabilityForTest, recordMachineRequestFailed } from '@/sync/domains/machines/reachability/machineReachability';
import { formatRetentionDuration } from '../managed/managedRetentionPresentation';
import { describeManagedCreation, isManagedCreationInterrupted } from '../managed/managedCreationPresentation';
import * as sandboxInventory from '../managed/hostMachineSandboxes';

import type { ActiveSelectionMachineGroup } from '../hooks/useActiveSelectionMachineGroups';
import {
    buildMachineAddHref,
    buildMachineCollection,
    partitionMachineCollectionRailRows,
    machineCollectionHref,
    machinePageHref,
    machinesIndexHref,
    resolveSelectedMachineCollectionKey,
    machineCollectionRowKey,
    machinePresetCollectionHref,
    machinePresetCollectionRowKey,
    isMachineCollectionRowSelected,
    managedMachineConsentKey,
} from './machineCollectionModel';

function managed(id: string, overrides: Partial<ManagedMachinePublicFullV1> = {}): ManagedMachinePublicFullV1 {
    return ManagedMachinePublicFullV1Schema.parse({ id, homeId: 'home-a', custodianAccountId: 'owner',
        launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Build box', choices: {} },
        controller: { machineId: 'controller', installationId: 'installation' }, allocation: 'bound', creationState: 'active',
        resource: { contributionRef: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, value: { nativeId: 'resource' } },
        desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, ...overrides });
}

function machine(id: string, overrides: Partial<Machine> & { displayName?: string; host?: string; platform?: string } = {}): Machine {
    const { displayName, host, platform, ...rest } = overrides;
    const fixture = createMachineFixture({ id });
    const published = {
        ...fixture,
        active: false,
        activeAt: 0,
        metadata: { ...fixture.metadata!, displayName, host: host ?? `${id}.local`, platform: platform ?? 'linux' },
        ...rest,
    };
    // These are answered census facts, including when the builder links a held projection.
    publishMachineActivity(published, published, []);
    return published;
}

function group(serverId: string, machines: Machine[], overrides: Partial<ActiveSelectionMachineGroup> = {}): ActiveSelectionMachineGroup {
    return { serverId, accountScope: { serverId, accountId: 'collection-account' }, serverName: `Home ${serverId}`, machines, status: 'idle', ...overrides };
}

afterEach(() => clearMachineRequestReachabilityForTest());

it('keeps a shown name out of the list and rail skeletons while metadata hydrates again', () => {
    const known = machine('collection-rehydrating-known', { displayName: 'Build desk' });
    const build = (machines: Machine[]) => buildMachineCollection({ groups: [group('a', machines)], groupedByHome: false })
        .sections.flatMap(section => section.rows);
    expect(build([known])[0]?.title).toBe('Build desk');
    const rows = build([
        { ...known, metadata: null, availability: undefined },
        machine('collection-never-named', { metadata: null, availability: undefined }),
    ]);
    const retained = rows.find(row => row.machineId === known.id);
    expect(retained?.title).toBe('Build desk');
    expect(retained?.hydrating).not.toBe(true);
    expect(rows.find(row => row.machineId === 'collection-never-named')?.hydrating).toBe(true);
});

it('resolves a cold 400-Machine group in one name pass and reuses the parts for host and native status', () => {
    let nameVisits = 0;
    const roster = Array.from({ length: 395 }, (_, index) => {
        const row = machine(`cold-${index}`);
        return { ...row, metadata: { ...row.metadata!, get displayName() {
            nameVisits++;
            return `Cold Machine ${index}`;
        } } };
    });
    const creation = managed('created', { enrolledMachineId: 'native-start' });
    const oneNamePass = resolveMachineDisplayNameParts(roster);
    expect(oneNamePass.size).toBe(roster.length);
    const visitsPerPass = nameVisits;
    expect(visitsPerPass).toBeGreaterThan(0);
    nameVisits = 0;
    const collection = buildMachineCollection({ groups: [group('a', [...roster,
        machine('studio-a', { host: 'studio' }),
        machine('studio-b', { host: 'studio' }),
        machine('distinct-host', { displayName: 'Corner Desk', host: 'workstation.local' }),
        machine('named-peer', { displayName: 'Build box', host: 'builder.local' }),
        machine('native-start', { host: 'provider-host.local',
            managedInputRuntime: { nativeReady: false, wakeState: null, state: 'starting' } }),
    ])], groupedByHome: false, managedByServerId: { a: [creation] } });
    const rows = collection.sections.flatMap(section => section.rows);
    const studio = rows.find(row => row.machineId === 'studio-a');
    const native = rows.find(row => row.machineId === 'native-start');
    expect(rows).toHaveLength(400);
    expect.soft(nameVisits, 'cold unchanged name-source visits match one resolver pass').toBe(visitsPerPass);
    expect.soft(studio?.titleParts).toMatchObject({ name: 'studio', hint: expect.any(String) });
    expect.soft(studio?.host).toBeNull();
    expect.soft(rows.find(row => row.machineId === 'distinct-host')).toMatchObject({
        title: 'Corner Desk', host: 'workstation.local',
    });
    expect.soft(native?.titleParts).toMatchObject({ name: 'Build box', hint: expect.any(String) });
    expect.soft(native?.presence).toBe(t('managedWake.starting', { machine: native!.title }));
});

it.each([
    { read: 'its failed setup', observation: { observedAt: 1, availability: 'unavailable', reason: 'bootstrap.installation_failed' } },
    { read: 'a later look at its provider', observation: { observedAt: 2, availability: 'present', power: 'running', reason: 'bootstrap.installation_failed' } },
] as const)('says of a one-off cloud computer that never came online that it may cost money, after $read', ({ observation }) => {
    // The app that made it was closed: no operation is left, only what the Home stored.
    const launch = { provider: { pluginId: 'machine.e2b', localId: 'e2b' }, schemaVersion: 1, name: 'E2B 1', choices: {} };
    const left = managed('never-joined', { controller: undefined, custodianAccountId: 'collection-account', launch, observation,
        resource: { contributionRef: launch.provider, schemaVersion: 1, value: { sandboxId: 'left' } },
        reviewedFacts: { launch, optionStatus: 'current', billing: { location: 'cloud', stoppedBilling: 'not-billed' }, prerequisites: [],
            retentionCapabilities: { supportedIntents: ['start', 'suspend', 'delete'] },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
    const { sections, count } = buildMachineCollection({ groups: [group('a', [])], groupedByHome: false, managedByServerId: { a: [left] } });
    expect(count).toBe(1);
    const row = sections[0]!.rows[0]!;
    expect(row.presence).toBe([t('managedMachines.creation.interruptedLead', { name: 'E2B 1', home: 'Home a' }),
        t('managedMachines.creation.mayBill')].join(' '));
    // Its own page has Delete.
    expect(machineCollectionHref(row, 'settings')).toContain('never-joined');
});

it("leaves a folder's server to its Project: Happier neither made that computer nor finishes setting it up", () => {
    const attached = managed('coder-workspace', { workspaceAttachment: { os: 'linux', arch: 'x64', home: '/home/dev' } });
    const { sections, count } = buildMachineCollection({ groups: [group('a', [machine('own')])], groupedByHome: false,
        managedByServerId: { a: [attached, managed('forgotten', { ...attached, id: 'forgotten', archivedAt: 1 })] } });
    expect(count).toBe(1);
    expect(sections.flatMap(section => section.rows.map(row => row.kind))).toEqual(['machine']);
    expect(isManagedCreationInterrupted(attached)).toBe(false);
});

it('keeps an explicit Home when the cloud entry opens outside the Machines collection', () => {
    expect(buildMachineAddHref({ path: 'create', serverId: 'notice/home' }))
        .toBe('/settings/machines/add?path=create&serverId=notice%2Fhome');
});

describe('machine collection rail partition', () => {
    it('counts only current preset allocations, scoped to the exact sandbox host installation', () => {
        const controller = { machineId: 'controller', installationId: 'installation' };
        const preset = { id: 'preset-a', revision: 1, contentEncryptionMode: 'plain' } as const;
        const stopped = { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' } as const;
        const running = { ...stopped, power: 'running' } as const;
        const rows = [
            managed('cloud', { preset, observation: stopped }),
            managed('canceled', { preset, creationState: 'canceled' }),
            managed('archived', { preset, archivedAt: 1 }),
            managed('removed', { preset, allocation: 'confirmed-absent', resource: undefined }),
            managed('running', { preset, acquisitionMode: 'resource-bound', controller, observation: running }),
            managed('kept', { preset, acquisitionMode: 'resource-bound', controller, observation: stopped }),
            managed('unobserved', { preset, acquisitionMode: 'resource-bound', controller }),
            managed('old-host', { preset, acquisitionMode: 'resource-bound',
                controller: { ...controller, installationId: 'previous' }, observation: running }),
        ];
        expect(sandboxInventory.projectManagedPresetAllocationCounts(rows).get(preset.id))
            .toEqual({ allocated: 1, running: 0, powerUnknown: false });
        expect(sandboxInventory.projectManagedPresetAllocationCounts(rows, controller).get(preset.id))
            .toEqual({ allocated: 3, running: 1, powerUnknown: true });
    });
    it('keeps policy sandboxes under their host rather than in the fleet regardless of retention or enrollment', () => {
        const sandbox = { ...managed('kept-sandbox'), acquisitionMode: 'resource-bound' as const };
        const scoped = { ...managed('session-sandbox', { creationScopeRetention: { effect: 'delete' }, enrolledMachineId: 'session-enrollment' }),
            acquisitionMode: 'resource-bound' as const };
        const enrolled = managed('enrolled-sandbox', { acquisitionMode: 'resource-bound', enrolledMachineId: 'sandbox-enrollment' });
        const archived = managed('archived-sandbox', { acquisitionMode: 'resource-bound', enrolledMachineId: 'archived-enrollment', archivedAt: 1 });
        const collection = buildMachineCollection({ groups: [group('a', [
            machine('controller', { displayName: 'Workstation', installationId: 'installation' }), machine('session-enrollment'),
            machine('sandbox-enrollment'), machine('archived-enrollment'),
        ])],
            groupedByHome: false, managedByServerId: { a: [sandbox, scoped, enrolled, archived, managed('created')] } });
        expect(collection.sections.flatMap(section => section.rows).map(row => row.managedId ?? row.machineId).sort())
            .toEqual(['controller', 'created']);
        expect(collection.count).toBe(2);
        expect(collection.machineCount).toBe(2);
    });
    it('publishes nonarchived sandbox counts for the exact host installation without fleet sandbox rows', () => {
        const controller = { machineId: 'controller', installationId: 'installation' };
        const sandbox = (id: string, overrides: Partial<ManagedMachinePublicFullV1> = {}) => managed(id, {
            acquisitionMode: 'resource-bound', controller, ...overrides,
        });
        const collection = buildMachineCollection({ groups: [group('a', [
            machine('controller', { installationId: 'installation' }), machine('other', { installationId: 'other-installation' }),
        ])], groupedByHome: false, managedByServerId: { a: [
            sandbox('kept'), sandbox('session', { creationScopeRetention: { effect: 'delete' } }),
            sandbox('archived', { archivedAt: 1 }), sandbox('replaced-host', { controller: { ...controller, installationId: 'previous' } }),
            sandbox('other-host', { controller: { machineId: 'other', installationId: 'other-installation' } }),
            managed('regular-computer'),
        ] } });
        const rows = collection.sections.flatMap(section => section.rows);
        expect(rows.find(row => row.machineId === 'controller')).toMatchObject({ sandboxCount: 2 });
        expect(rows.find(row => row.machineId === 'other')).toMatchObject({ sandboxCount: 1 });
        expect(rows.map(row => row.managedId).filter(Boolean)).toEqual(['regular-computer']);
    });
    it('counts active collection members while keeping ended enrollments in Archive', () => {
        const roster = [machine('offline'), machine('shared', { isShared: true }),
            machine('guest'), machine('archived-enrollment'), machine('ended-enrollment'),
            machine('revoked', { revokedAt: 1 }),
            machine('runner', { kind: 'ephemeral_session_runner' })];
        const collection = buildMachineCollection({ groups: [group('a', roster.filter(isMachineVisibleForSelection))], groupedByHome: false,
            managedByServerId: { a: [
                managed('archived', { enrolledMachineId: 'archived-enrollment', archivedAt: 1 }),
                managed('ended', { enrolledMachineId: 'ended-enrollment', allocation: 'confirmed-absent' }),
            ] } });
        const rows = collection.sections.filter(section => !section.archived).flatMap(section => section.rows);
        expect(rows.map(row => row.machineId).sort()).toEqual(['guest', 'offline', 'shared']);
        expect(collection.machineCount).toBe(rows.length);
    });
    it('excludes a linked predecessor from the Machines list and its offline fold', () => {
        const collection = buildMachineCollection({ groups: [group('a', [
            machine('current', { active: false }),
            machine('previous-install', { active: false, replacedByMachineId: 'current' }),
            machine('revoked', { active: false, revokedAt: 1 }),
            machine('session-runner', { active: false, kind: 'ephemeral_session_runner' }),
        ])], groupedByHome: false });
        const rows = collection.sections.flatMap(section => section.rows);
        expect(rows.map(row => row.machineId)).toEqual(['current']);
        expect(collection.machineCount).toBe(1);
        expect(partitionMachineCollectionRailRows(rows, true).offline.map(row => row.machineId)).toEqual(['current']);
    });
    it('shows a removed container enrollment as offline before Check now and ended after provider absence', () => {
        const container = managed('container', { enrolledMachineId: 'removed-enrollment', custodianAccountId: 'collection-account' });
        const record = managed('container', { ...container, reviewedFacts: {
            launch: container.launch, optionStatus: 'current', billing: { location: 'local', stoppedBilling: 'not-billed' },
            prerequisites: [], retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        } });
        const sections = (creation: ManagedMachinePublicFullV1) => buildMachineCollection({
            groups: [group('a', [])], groupedByHome: false, managedByServerId: { a: [creation] },
        }).sections;

        const unchecked = sections(record);
        expect.soft(unchecked.find(section => section.title === t('machines.destinations.created'))?.rows)
            .toEqual([expect.objectContaining({
                managedId: record.id, presence: t('status.offline'), presenceWord: t('status.offline'),
            })]);
        expect(machineCollectionHref(unchecked[0]!.rows[0]!)).toContain(record.id);

        // A member's computer isn't in a Team admin's own machines: that says nothing about it.
        const elsewhere = buildMachineCollection({ groups: [{ ...group('a', []), accountScope: { serverId: 'a', accountId: 'team-admin' } }],
            groupedByHome: false, managedByServerId: { a: [record] } }).sections.flatMap(section => section.rows);
        expect(elsewhere).toEqual([expect.objectContaining({ managedId: record.id, presence: t('managedMachines.creation.resourceReady') })]);

        // A replaced registration left the list but still exists, as its own page says.
        const replaced = buildMachineCollection({ groups: [group('a', [machine('removed-enrollment', { active: true, replacedByMachineId: 'successor' })])],
            groupedByHome: false, managedByServerId: { a: [record] } }).sections.flatMap(section => section.rows);
        expect(replaced).toEqual([expect.objectContaining({ managedId: record.id, presence: t('managedMachines.creation.resourceReady') })]);

        const absent = managed(record.id, { ...record, observation: { observedAt: 1, availability: 'absent' } });
        expect(sections(absent).find(section => section.archived)?.rows)
            .toEqual([expect.objectContaining({ managedId: record.id, presence: t('managedPower.ended') })]);
        expect(describeManagedCreation(absent)).toMatchObject({
            line: t('managedPower.resourceAbsent'), actions: expect.arrayContaining(['deleteNow']),
        });
    });
    it('keeps a shared managed guest with its custodian alongside shared ordinary Machines', () => {
        const access = { custodian: { accountId: 'alice', displayName: 'Alice' },
            role: 'use', resourceMode: 'plain', accessState: 'ready' } as const;
        const collection = buildMachineCollection({ groups: [group('a', [
            machine('shared-guest', { isShared: true, access }),
            machine('shared-host', { isShared: true, access }), machine('own-guest'),
        ])], groupedByHome: false, managedByServerId: { a: [
            managed('shared-created', { enrolledMachineId: 'shared-guest', custodianAccountId: 'alice' }),
            managed('own-created', { enrolledMachineId: 'own-guest' }),
        ] } });
        const shared = collection.sections.find(section => section.title === t('machines.destinations.shared', { team: 'Alice' }));
        expect(shared?.rows.map(row => row.machineId).sort()).toEqual(['shared-guest', 'shared-host']);
        const created = collection.sections.find(section => section.title === t('machines.destinations.created'));
        expect(created?.rows.map(row => row.machineId)).toEqual(['own-guest']);
        expect(machineCollectionHref(shared!.rows.find(row => row.machineId === 'shared-guest')!))
            .toBe('/settings/machines/shared-guest?serverId=a');
        expect(collection.machineCount).toBe(3);
    });
    it('keeps enrolled creations in Created by Happier with their live presence and own name', () => {
        const nowMs = Date.now();
        const collection = buildMachineCollection({ groups: [group('a', [machine('joined', {
            displayName: 'Build box', host: 'lima-generated-host', active: true, activeAt: nowMs,
        })])], groupedByHome: false, nowMs,
            managedByServerId: { a: [managed('created', { enrolledMachineId: 'joined' })] } });
        const created = collection.sections.find(section => section.title === t('machines.destinations.created'));
        expect(created?.rows).toEqual([expect.objectContaining({ title: 'Build box', online: true, host: null })]);
        expect(collection.count).toBe(1);
        expect(machineCollectionHref(created!.rows[0]!)).toBe('/settings/machines/joined?serverId=a');
    });
    it('reserves an unread arrival slot in the group its presence already decides, so it does not move once its name is read', () => {
        const nowMs = 1_000_000_000;
        const rows = buildMachineCollection({ groups: [group('a', [machine('known'),
            machine('arrival', { metadata: null, availability: undefined }),
            machine('live-arrival', { metadata: null, availability: undefined, active: true, activeAt: nowMs })])],
            groupedByHome: false, nowMs }).sections[0]!.rows;
        expect(rows.find(row => row.machineId === 'arrival')?.hydrating).toBe(true);
        const partition = partitionMachineCollectionRailRows(rows, true);
        expect(partition.inline.map(row => row.machineId)).toEqual(['live-arrival']);
        expect(partition.offline.map(row => row.machineId).sort()).toEqual(['arrival', 'known']);
    });
    it('lands every row in its final group before the Account scope resolves: offline records fold as Offline, live ones stay up top', () => {
        const nowMs = 1_000_000_000;
        const machines = [
            machine('alpha-offline', { active: true, activeAt: 1 }),
            machine('beta-live', { active: true, activeAt: nowMs }),
            machine('gamma-offline'),
        ];
        const rows = buildMachineCollection({ groups: [group('a', machines, { accountScope: null })], groupedByHome: false, nowMs }).sections[0]!.rows;
        expect(rows.map(row => row.machineId)).toEqual(['beta-live', 'alpha-offline', 'gamma-offline']);
        expect(rows.map(row => row.status)).toEqual(['unknown', 'offline', 'offline']);
        expect(rows.some(row => row.presence === t('common.unknown'))).toBe(false);
        const partition = partitionMachineCollectionRailRows(rows, true);
        expect(partition.inline.map(row => row.machineId)).toEqual(['beta-live']);
        expect(partition.offline.map(row => row.machineId)).toEqual(['alpha-offline', 'gamma-offline']);

        const resolved = buildMachineCollection({ groups: [group('a', machines)], groupedByHome: false, nowMs }).sections[0]!.rows;
        expect(resolved.map(row => [row.machineId, row.status])).toEqual([
            ['beta-live', 'online'], ['alpha-offline', 'offline'], ['gamma-offline', 'offline'],
        ]);
    });
    it('keeps long-offline machines folded when the last online machine expires', () => {
        const nowMs = 1_000_000_000;
        const machines = [
            machine('studio', { active: true, activeAt: nowMs }),
            ...Array.from({ length: 9 }, (_, index) => machine(`retired-${index}`, {
                displayName: 'lima-happier-fresh', activeAt: 1,
            })),
        ];
        const readRows = (at: number) => buildMachineCollection({
            groups: [group('a', machines)], groupedByHome: false, nowMs: at,
        }).sections[0]!.rows;

        const mixed = partitionMachineCollectionRailRows(readRows(nowMs), true);
        expect(mixed.inline.map(machineCollectionRowKey)).toEqual(['machine:a:studio']);
        expect(mixed.offline).toHaveLength(9);

        const expiredRows = readRows(nowMs + 10 * 60_000);
        expect(expiredRows.every(row => !row.online)).toBe(true);
        const expired = partitionMachineCollectionRailRows(expiredRows, true);
        expect(expired.inline).toEqual([]);
        expect(expired.offline).toEqual(expiredRows);
    });

    it('keeps offline folds scoped to each Home and ownership group even if that group is entirely offline', () => {
        const shared = machine('shared', { isShared: true, access: {
            custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', resourceMode: 'plain', accessState: 'ready',
        } });
        const collection = buildMachineCollection({
            groups: [group('a', [
                ...Array.from({ length: 9 }, (_, index) => machine(`owned-${index}`)), shared,
            ]), group('b', [shared])], groupedByHome: true,
        });
        const partitions = collection.sections.map(section => partitionMachineCollectionRailRows(section.rows, true));
        expect(partitions.map(partition => partition.inline)).toEqual([[], [], []]);
        expect(partitions.map(partition => partition.offline.map(machineCollectionRowKey))).toEqual([
            Array.from({ length: 9 }, (_, index) => `machine:a:owned-${index}`), ['machine:a:shared'], ['machine:b:shared'],
        ]);
    });

    it('keeps short rails inline and does not create an empty fold for an online or empty section', () => {
        const rows = buildMachineCollection({
            groups: [group('a', [machine('offline')])], groupedByHome: false,
        }).sections[0]!.rows;
        expect(partitionMachineCollectionRailRows(rows, false)).toEqual({ inline: rows, offline: [] });
        const online = buildMachineCollection({
            groups: [group('a', [machine('online', { active: true, activeAt: Date.now() })])], groupedByHome: false,
        }).sections[0]!.rows;
        expect(partitionMachineCollectionRailRows(online, true)).toEqual({ inline: online, offline: [] });
        expect(partitionMachineCollectionRailRows([], true)).toEqual({ inline: [], offline: [] });
    });
});

describe('buildMachineCollection', () => {
    it.each([
        { homes: ['signedOut', 'loading'], loading: true },
        { homes: ['idle', 'loading'], loading: false },
        { homes: ['signedOut', 'idle'], loading: false },
    ] as const)('waits only while every signed-in Home is still being read ($homes)', ({ homes, loading }) => {
        const collection = buildMachineCollection({ groupedByHome: true, groups: homes.map((status, index) => group(`home-${index}`, [], { status })) });
        expect(collection).toMatchObject({ count: 0, firstAnswerPending: loading });
    });

    it('never presents a recently present machine as online after that Home cannot reach it', () => {
        const present = machine('unreachable', { active: true, activeAt: Date.now() });
        recordMachineRequestFailed({ serverId: 'a', accountId: 'collection-account', machineId: present.id, observedAtMs: Date.now() + 1 });

        const row = buildMachineCollection({ groups: [group('a', [present])], groupedByHome: false })
            .sections.flatMap(section => section.rows)[0];

        expect(row).toMatchObject({ kind: 'machine', machineId: present.id, online: false });
        expect(row?.presence).not.toBe(t('settingsOverview.machineOnline'));
    });

    it('contracts enrolled managed rows without discarding observed retained sleep or borrowing another Home power', () => {
        const stopped = managed('retained', { enrolledMachineId: 'guest', wakeOnAcceptedMessage: true,
            retention: { kind: 'unused', afterMs: 3600000, effect: 'stop' },
            observation: { observedAt: 10, availability: 'present', power: 'stopped', storage: 'retained' } });
        const guest = machine('guest', { managedInputRuntime: { nativeReady: false, wakeState: 'asleep', state: 'asleep' } });
        const collection = buildMachineCollection({ groups: [group('a', [guest]), group('b', [machine('guest')])], groupedByHome: true,
            managedByServerId: { a: [stopped] } });
        const rows = collection.sections.flatMap(section => section.rows);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({ kind: 'machine', machineId: 'guest', online: false, presence: t('managedPower.asleep') });
        expect(rows[1]?.presence).not.toBe(t('managedPower.asleep'));
        expect(partitionMachineCollectionRailRows(rows, true).offline.map(row => row.serverId)).toEqual(['b']);
        expect(partitionMachineCollectionRailRows(rows, true).inline).toContain(rows[0]);
    });
    it('keeps recipient-safe native status inline without requiring the private managed inventory', () => {
        const collection = buildMachineCollection({ groups: [group('a', [
            machine('sleeping', { managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep' } }),
            machine('starting', { managedInputRuntime: { nativeReady: false, wakeState: null, state: 'starting' } }),
            machine('offline'),
        ])], groupedByHome: false });
        const rows = collection.sections.flatMap(section => section.rows);
        const partition = partitionMachineCollectionRailRows(rows, true);
        expect(partition.offline.map(row => row.machineId)).toEqual(['offline']);
        expect(partition.inline.map(row => row.machineId).sort()).toEqual(['sleeping', 'starting']);
    });
    it('reopens archived recovery from its retained managed id even after enrollment', () => {
        const collection = buildMachineCollection({ groups: [group('a', [machine('joined')])], groupedByHome: false,
            managedByServerId: { a: [managed('retired', { archivedAt: 1, enrolledMachineId: 'joined',
                cleanup: { disposition: 'unavailable', reason: 'plugin_removed' } })] } });
        const row = collection.sections.flatMap(section => section.rows).find(row => row.kind === 'managed');
        expect(row).toMatchObject({ kind: 'managed', managedId: 'retired', serverId: 'a' });
        expect(collection.sections.find(section => section.rows.includes(row!))?.archived).toBe(true);
        expect(machineCollectionHref(row!)).toBe('/settings/machines/managed/retired?serverId=a');
        expect(collection.machineCount).toBe(0);
        expect(collection.count).toBe(1);
    });
    it.each([false, true])('opens a confirmed-absent enrolled resource at its retained receipt (Machine retained: %s)', retained => {
        const collection = buildMachineCollection({ groups: [group('a', retained ? [machine('deleted-guest')] : [])], groupedByHome: false,
            managedByServerId: { a: [managed('removed', { allocation: 'confirmed-absent', enrolledMachineId: 'deleted-guest',
                desired: 'delete', observation: { observedAt: 20, availability: 'absent' } })] } });
        const row = collection.sections.flatMap(section => section.rows)[0]!;
        expect(row).toMatchObject({ kind: 'managed', managedId: 'removed', presence: t('managedPower.ended') });
        expect(machineCollectionHref(row)).toBe('/settings/machines/managed/removed?serverId=a');
        expect(machineCollectionHref(row, 'rail')).toBe('/machines/managed/removed?serverId=a');
    });
    it.each([false, true])('names an opaque cleanup-pending creation without private launch data (enrollment retained: %s)', retained => {
        const opaque = ManagedOpaquePresetMachineV1Schema.parse({
            id: 'opaque-creation', homeId: 'home-a', custodianAccountId: 'owner',
            preset: { id: 'sealed-preset', revision: 1, contentEncryptionMode: 'e2ee' },
            enrolledMachineId: 'guest', allocation: 'bound', creationState: 'active',
            desired: 'delete', desiredWhen: 'now', intentRevision: 1,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: 20, availability: 'present', power: 'stopped' },
            cleanup: { disposition: 'pending', reason: 'cleanup_pending' },
        });
        const guest = machine('guest');
        const collection = buildMachineCollection({ groups: [group('a', retained ? [guest] : [])], groupedByHome: false,
            managedByServerId: { a: [opaque] } });
        const rows = collection.sections.flatMap(section => section.rows);
        expect(rows).toHaveLength(1);
        const name = getMachineDisplayName(retained ? guest : { id: opaque.id });
        expect(rows[0]).toMatchObject({ ...(retained ? { kind: 'machine', machineId: guest.id } : { kind: 'managed', managedId: opaque.id }), title: name,
            titleParts: { name, hint: null } });
        expect(machineCollectionHref(rows[0]!)).toBe(retained ? '/settings/machines/guest?serverId=a'
            : '/settings/machines/managed/opaque-creation?serverId=a');
    });
    it.each([false, true])('names the waiting Delete cause for a standalone or enrolled computer (enrolled: %s)', enrolled => {
        const controller = machine('controller', { displayName: 'Build desk', installationId: 'installation' });
        const guest = machine('guest', { managedInputRuntime: { state: 'asleep', wakeState: 'asleep', nativeReady: false } });
        const pending = managed('deleting', { desired: 'delete', cleanup: { disposition: 'pending', reason: 'delete_requested' },
            ...(enrolled ? { enrolledMachineId: guest.id } : {}) });
        const cases = [
            { row: pending, machines: [controller], expected: 'Deletion will continue when Build desk comes online.' },
            { row: pending, machines: [], expected: 'The computer that managed it is gone, so the deletion waits.' },
            { row: pending, machines: [{ ...controller, installationId: 'new-installation' }], expected: 'The computer that managed it is gone, so the deletion waits.' },
            { row: { ...pending, controller: undefined }, machines: [], expected: 'Not deleted yet. Press Delete again.' },
            { row: { ...pending, controller: undefined, homePower: true }, machines: [], expected: 'The Home will delete this computer.' },
            { row: { ...pending, launch: { ...pending.launch, provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' } } },
                machines: [controller], expected: 'Deletion will continue when Build desk comes online.' },
        ] satisfies { row: ManagedMachinePublicFullV1; machines: Machine[]; expected: string }[];
        for (const { row, machines, expected } of cases) {
            const collection = buildMachineCollection({ groups: [group('a', enrolled ? [guest, ...machines] : machines,
                { accountScope: { serverId: 'a', accountId: 'owner' } })], groupedByHome: false, managedByServerId: { a: [row] } });
            const rendered = collection.sections.flatMap(section => section.rows)
                .find(candidate => enrolled ? candidate.machineId === guest.id : candidate.managedId === pending.id);
            expect.soft(rendered?.presence).toBe(expected);
        }
    });
    it('moves ended created machines into Archive, but keeps one whose cleanup is still open in the live list', () => {
        const collection = buildMachineCollection({ groups: [group('a', [])], groupedByHome: false,
            managedByServerId: { a: [managed('live'),
                managed('gone', { allocation: 'confirmed-absent', desired: 'delete', observation: { observedAt: 20, availability: 'absent' } }),
                managed('never', { creationState: 'canceled', allocation: 'confirmed-absent', resource: undefined, desired: 'delete' }),
                managed('cleaning', { desired: 'delete', observation: { observedAt: 20, availability: 'absent' },
                    cleanup: { disposition: 'unavailable', reason: 'plugin_removed' } })] } });
        const ids = (archived: boolean) => collection.sections.filter(section => Boolean(section.archived) === archived)
            .flatMap(section => section.rows).map(row => row.kind === 'managed' ? row.managedId : row.machineId).sort();
        expect(ids(false)).toEqual(['cleaning', 'live']);
        expect(ids(true)).toEqual(['gone', 'never']);
        expect(collection.machineCount).toBe(2);
    });
    it('keeps the opened name of canceled and ended Home computers without native launch facts', async () => {
        const terminal = { allocation: 'confirmed-absent', desired: 'delete', enrolledMachineId: undefined,
            observation: { availability: 'absent', power: 'unknown', observedAt: 2 } } as const;
        const answers = [answerHomeProvidedComputer({ ...terminal, id: 'early-stop', creationState: 'canceled',
            homeCreation: { errorCode: 'creation_canceled' } }),
        answerHomeProvidedComputer({ ...terminal, id: 'ordinary-delete' })];
        const rows = await openManagedMachineReadSnapshotsAtCustody(answers.map((answer, index) => ({
            machine: answer.machine,
            presetContent: { recipientEnvelope: null, content: { t: 'plain', v: {
                v: 1, name: index === 0 ? 'Cloud café' : 'Build desk', funding: { kind: 'home', size: 'small' },
            } } },
        })), null);
        const collection = buildMachineCollection({ groups: [group('a', [])], groupedByHome: false, managedByServerId: { a: rows } });
        expect(collection.sections.find(section => section.archived)?.rows).toEqual(expect.arrayContaining([
            expect.objectContaining({ managedId: 'early-stop', title: 'Cloud café', presenceWord: t('managedMachines.creation.canceledShort') }),
            expect.objectContaining({ managedId: 'ordinary-delete', title: 'Build desk', presenceWord: t('managedPower.ended') }),
        ]));
    });
    it('tells same-named created Machines apart across enrolled, pending and ended rows', () => {
        const collection = buildMachineCollection({ groups: [group('a', [machine('guest-1234', { host: 'provider-generated' })])],
            groupedByHome: false, managedByServerId: { a: [
                managed('created-joined', { enrolledMachineId: 'guest-1234' }),
                managed('cua1-pending'),
                managed('cua2-ended', { allocation: 'confirmed-absent', desired: 'delete' }),
            ] } });
        const active = collection.sections.filter(section => !section.archived).flatMap(section => section.rows);
        const archived = collection.sections.filter(section => section.archived).flatMap(section => section.rows);
        expect(active.map(row => row.title).sort()).toEqual(['Build box · cua1', 'Build box · gues']);
        expect(archived.map(row => row.title)).toEqual(['Build box · cua2']);
        expect(collection.machineCount).toBe(2);
        expect(buildMachineCollection({ groups: [group('a', [machine('guest-1234')])], groupedByHome: false,
            managedByServerId: { a: [managed('created-joined', { enrolledMachineId: 'guest-1234' }), managed('cua1-pending'),
                managed('cua2-ended', { allocation: 'confirmed-absent' })] }, query: 'cua2' }).sections.flatMap(section => section.rows))
            .toEqual([expect.objectContaining({ managedId: 'cua2-ended', title: 'Build box · cua2' })]);
    });
    it('counts active creations without enrollments and excludes presets and Archive', () => {
        const preset = createPlainManagedMachinePresetFixture({ id: 'recipe', homeId: 'home-a', revision: 1, name: 'Build recipe',
            owner: { kind: 'account', accountId: 'owner' }, launch: managed('m').launch, controller: managed('m').controller }).opened;
        const collection = buildMachineCollection({ groups: [group('a', [machine('mine'), machine('other')])], groupedByHome: false,
            managedByServerId: { a: [managed('pending'), managed('retired', { archivedAt: 0 })] }, presetsByServerId: { a: [preset] } });
        const liveRows = collection.sections.filter(section => !section.archived).flatMap(section => section.rows);
        expect(liveRows).toHaveLength(3);
        expect(collection.machineCount).toBe(3);
    });
    it('reserves only the unread row when a name arrives beside hydrated machines', () => {
        const ready = buildMachineCollection({ groups: [group('a', [machine('mine')])], groupedByHome: false });
        expect(ready.firstAnswerPending).toBe(false);
        const hydrating = buildMachineCollection({ groups: [group('a', [machine('mine'), machine('new', { metadata: null, availability: undefined })])], groupedByHome: false });
        expect(hydrating.firstAnswerPending).toBe(false);
        expect(hydrating.sections.flatMap(section => section.rows).filter(row => row.hydrating)).toHaveLength(1);
        const pending = buildMachineCollection({ groups: [group('a', [machine('new', { metadata: null, availability: undefined })])], groupedByHome: false });
        expect(pending.firstAnswerPending).toBe(true);
    });
    it('titles the machines Happier created, beside your own machines', () => {
        const collection = buildMachineCollection({ groups: [group('a', [machine('mine')])], groupedByHome: false,
            managedByServerId: { a: [managed('pending')] } });
        expect(collection.sections.map(section => section.title)).toEqual([t('machines.destinations.yours'), t('machines.destinations.created')]);
    });
    describe('cloud computers', () => {
        const at = (pluginId: string, localId: string) => ({ launch: { provider: { pluginId, localId }, schemaVersion: 1, name: localId, choices: {} },
            resource: { contributionRef: { pluginId, localId }, schemaVersion: 1, value: { nativeId: localId } } });
        const cloud = (id: string, overrides: Partial<ManagedMachinePublicFullV1> = {}) => managed(id, { ...at('happier.machine.e2b', 'e2b'),
            custodianAccountId: 'collection-account', retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' },
            observation: { availability: 'present', observedAt: 1, power: 'running' }, ...overrides });
        const build = (machines: Machine[], rows: ManagedMachinePublicFullV1[]) => buildMachineCollection({ groups: [group('a', machines)],
            groupedByHome: false, managedByServerId: { a: rows } });
        const rowsOf = (collection: ReturnType<typeof build>, title: string) => collection.sections.find(section => section.title === title)?.rows ?? [];
        const cloudTitle = t('managedMachines.picker.kinds.cloud');

        it('stand in their own group, apart from your own and from what Happier made on your own hardware', () => {
            const access = { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage' as const, resourceMode: 'plain' as const, accessState: 'ready' as const };
            const collection = build([machine('mine'), machine('awake'), machine('hers', { isShared: true, access })], [
                cloud('created', { enrolledMachineId: 'awake' }), cloud('starting'),
                cloud('hers-created', { enrolledMachineId: 'hers', custodianAccountId: 'alice' }),
                managed('container', at('happier.devcontainer', 'devcontainer')),
            ]);
            expect(collection.sections.map(section => section.title)).toEqual([t('machines.destinations.yours'), cloudTitle,
                t('machines.destinations.created'), t('machines.destinations.shared', { team: 'Alice' })]);
            expect(rowsOf(collection, cloudTitle).map(row => row.kind === 'managed' ? row.managedId : row.machineId).sort()).toEqual(['awake', 'starting']);
        });

        it('say who pays and when they stop, and offer the one power change that fits', () => {
            const collection = build([machine('awake'), machine('asleep')], [cloud('one', { enrolledMachineId: 'awake' }),
                cloud('two', { enrolledMachineId: 'asleep', observation: { availability: 'present', observedAt: 1, power: 'suspended' } })]);
            const rows = new Map(rowsOf(collection, cloudTitle).map(row => [row.machineId, row.cloud]));
            const payer = t('managedMachines.receipt.paidByAccount', { provider: 'E2B' });
            expect(rows.get('awake')).toEqual({ managedId: 'one', payer, power: 'suspend',
                stops: t('managedRetention.suspendAfterUnused', { duration: formatRetentionDuration(3_600_000) }) });
            // It is off already: when it would stop is no news.
            expect(rows.get('asleep')).toEqual({ managedId: 'two', payer, power: 'resume' });
        });

        it('say one nobody deletes stays on, whatever Delete rule it was saved with', () => {
            const retention = { kind: 'unused', afterMs: 3_600_000, effect: 'delete' } as const;
            const stops = (overrides: Partial<ManagedMachinePublicFullV1>) => rowsOf(build([machine('awake')],
                [cloud('one', { enrolledMachineId: 'awake', controller: undefined, retention, ...overrides })]), cloudTitle)[0]?.cloud?.stops;
            expect(stops({})).toBe(t('managedRetention.untilDelete'));
            expect(stops({ homePower: true })).toBe(t('managedRetention.deleteAfterUnused', { duration: formatRetentionDuration(3_600_000) }));
        });

        it('say that the person\'s hours pay for one the Home provides, not its provider account', async () => {
            const provided = await openHomeProvidedComputer({ enrolledMachineId: 'awake', custodianAccountId: 'collection-account' });
            const row = rowsOf(build([machine('awake')], [provided as ManagedMachinePublicFullV1]), cloudTitle)[0];
            expect(row?.cloud?.payer).toBe(t('cloudComputers.yourHours'));
        });

        it('tell a person who may not control one neither who pays nor how to stop it', () => {
            const controller = (role: 'use' | 'manage') => machine('controller', { access: { custodian: { accountId: 'alice', displayName: 'Alice' },
                role, resourceMode: 'plain', accessState: 'ready' } });
            const others = cloud('others', { custodianAccountId: 'alice' });
            expect(rowsOf(build([controller('use')], [others]), cloudTitle)[0]?.cloud).toBeUndefined();
            expect(rowsOf(build([controller('manage')], [others]), cloudTitle)[0]?.cloud).toBeDefined();
        });

        it('offer only Start to a person who may use one its owner lets messages start', () => {
            const facts = (power: 'running' | 'suspended', overrides: Partial<ManagedMachinePublicFullV1> = {}) => rowsOf(build([], [cloud('others', {
                custodianAccountId: 'alice', guestActivityRole: 'use', homePower: true, wakeOnAcceptedMessage: true,
                observation: { availability: 'present', observedAt: 1, power }, ...overrides })]), cloudTitle)[0]?.cloud;
            expect(facts('suspended')).toEqual({ managedId: 'others', power: 'resume' });
            expect(facts('running')).toBeUndefined();
            expect(facts('suspended', { wakeOnAcceptedMessage: false })).toBeUndefined();
            expect(facts('suspended', { desired: 'delete' })).toBeUndefined();
            expect(facts('suspended', { enrollmentAccountId: 'alice' })).toEqual({ managedId: 'others', power: 'resume' });
            expect(facts('suspended', { enrollmentAccountId: 'collection-account' })).toEqual({ managedId: 'others', power: 'resume' });
            expect(facts('suspended', { enrollmentAccountId: 'somebody else' })).toBeUndefined();
        });

        it('offer no power change for a canceled, gone or unread computer', () => {
            const power = (overrides: Partial<ManagedMachinePublicFullV1>) => rowsOf(build([], [cloud('one', overrides)]), cloudTitle)[0]?.cloud?.power;
            expect(power({})).toBe('suspend');
            expect(power({ creationState: 'canceled' })).toBeUndefined();
            expect(power({ observation: { availability: 'present', observedAt: 1, power: 'unknown' } })).toBeUndefined();
            expect(power({ observation: { availability: 'absent', observedAt: 1 } })).toBeUndefined();
        });
    });
    it('says a creation is waiting on the user while its installer holds their consent', () => {
        const input = { groups: [group('a', [])], groupedByHome: false, managedByServerId: { a: [managed('pending'), managed('other')] } };
        const presence = (collection: ReturnType<typeof buildMachineCollection>) => Object.fromEntries(collection.sections
            .flatMap(section => section.rows).map(row => [row.kind === 'managed' ? row.managedId : row.machineId, row.presence]));
        const waiting = presence(buildMachineCollection({ ...input, awaitingConsent: new Set([managedMachineConsentKey('a', 'pending')]) }));
        expect(waiting.pending).toBe(t('approvals.waitingForYou'));
        expect(waiting.other).toBe(presence(buildMachineCollection(input)).other);
        expect(presence(buildMachineCollection(input)).pending).not.toBe(t('approvals.waitingForYou'));
    });
    // UI-FINAL-1116: the rail said "May exist" while the machine's own page said its creation was in progress.
    it('says Creating on the row while its acquire runs, and May exist without one', () => {
        const submitted = managed('creating', { allocation: 'may-exist', resource: undefined });
        const acquiring = { serverId: 'a', observation: 'available' as const, isUnavailableProjection: false,
            snapshot: { version: 1 as const, operationId: 'acquire', revision: 1, actionId: 'machines.managed.acquire' as const,
                state: 'running' as const, scope: { accountId: 'owner', machineId: 'controller' }, title: 'Create machine',
                createdAt: 10, startedAt: 10, cancellation: 'supported' as const, domainRef: { kind: 'managedMachine' as const, id: 'creating' } } };
        const input = { groups: [group('a', [])], groupedByHome: false, managedByServerId: { a: [submitted] } };
        const row = (collection: ReturnType<typeof buildMachineCollection>) => collection.sections.flatMap(section => section.rows)
            .find(candidate => candidate.managedId === 'creating');
        expect(row(buildMachineCollection({ ...input,
            creationOperations: new Map([[managedMachineConsentKey('a', 'creating'), acquiring]]) })))
            .toMatchObject({ presence: t('managedMachines.creation.creatingShort'), presenceWord: t('managedMachines.creation.creatingShort') });
        expect(row(buildMachineCollection(input))).toMatchObject({ presenceWord: t('managedMachines.creation.mayExistShort') });
    });
    // TH D3 (11-15) supersedes UIR5c's full line: a row's status cell is the state's one word on every width.
    it('gives an ended created machine one short word as its presence and rail word', () => {
        const collection = buildMachineCollection({ groups: [group('a', [])], groupedByHome: false,
            managedByServerId: { a: [managed('ended', { allocation: 'confirmed-absent', creationState: 'canceled' }), managed('live')] } });
        const rows = collection.sections.flatMap(section => section.rows);
        expect(rows.find(row => row.managedId === 'ended')).toMatchObject({ presence: t('managedPower.ended'), presenceWord: t('managedPower.ended') });
        expect(rows.find(row => row.managedId === 'live')).not.toHaveProperty('presenceWord');
    });
    it('names preset audiences from the exact Home and owner rather than the operation label', () => {
        const preset = createPlainManagedMachinePresetFixture({ id: 'recipe', homeId: 'home-a', revision: 1, name: 'Build recipe',
            owner: { kind: 'team', teamId: 'same-id' }, launch: managed('m').launch, controller: managed('m').controller }).opened;
        const collection = buildMachineCollection({ groups: [group('a', []), group('b', [])], groupedByHome: true,
            presetsByServerId: { a: [preset, { ...preset, id: 'personal', owner: { kind: 'account', accountId: 'owner' } }], b: [preset] },
            teamNamesByServerId: { a: { 'same-id': 'Design' }, b: { 'same-id': 'Engineering' } } });
        expect(Object.fromEntries(collection.presetSections[0]!.rows.map(row => [row.presetId, row.audience])))
            .toEqual({ recipe: 'Design', personal: t('machinePresets.ownerPersonal') });
        expect(collection.presetSections[1]?.rows[0]?.audience).toBe('Engineering');
    });
    it('omits an unavailable custodian suffix instead of inventing an Unknown owner', () => {
        const collection = buildMachineCollection({ groups: [group('a', [machine('shared', { isShared: true })])], groupedByHome: false });
        expect(collection.sections[0]?.title).toBe(t('machines.destinations.sharedWithoutOwner'));
    });
    it('lists a search that matches only presets instead of reserving a first read (TH MB-1)', () => {
        const preset = createPlainManagedMachinePresetFixture({ id: 'fixed', homeId: 'home-a', revision: 1, name: 'g1-fixed',
            owner: { kind: 'account', accountId: 'owner' }, launch: managed('m').launch, controller: managed('m').controller }).opened;
        const collection = buildMachineCollection({ groups: [group('a', [machine('m1', { displayName: 'Builder' })])], groupedByHome: false,
            presetsByServerId: { a: [preset, { ...preset, id: 'old', name: 'g1-fixed old', archivedAt: 0 }] }, query: 'g1-fixed' });
        expect(collection.firstAnswerPending).toBe(false);
        expect(collection.presetSections[0]?.rows.map(row => row.presetId)).toEqual(['fixed']);
        expect(collection.presetSections[0]?.archivedRows.map(row => row.presetId)).toEqual(['old']);
    });
    it('keeps accessible presets separate from actual machines and scopes archive/search navigation to their Home', () => {
        const preset = createPlainManagedMachinePresetFixture({ id: 'recipe /', homeId: 'home-a', revision: 2, name: 'Build recipe',
            owner: { kind: 'account', accountId: 'owner' }, launch: managed('m').launch, controller: managed('m').controller }).opened;
        const collection = buildMachineCollection({ groups: [group('a', []), group('b', [])], groupedByHome: true,
            presetsByServerId: { a: [preset, { ...preset, id: 'archived', archivedAt: 0 }], b: [{ ...preset, homeId: 'home-b' }] }, query: 'BUILD' });
        expect(collection.sections.flatMap(section => section.rows)).toEqual([]);
        // Archived presets fold under the section's Archive, as retired Machines do (TH D-G); search still reaches them.
        expect(collection.presetSections.map(section => section.rows.map(machinePresetCollectionRowKey))).toEqual([
            ['preset:a:recipe /'], ['preset:b:recipe /'],
        ]);
        expect(collection.presetSections.map(section => section.archivedRows.map(machinePresetCollectionRowKey))).toEqual([
            ['preset:a:archived'], [],
        ]);
        expect(machinePresetCollectionHref(collection.presetSections[0]!.rows[0]!)).toBe('/settings/machines/presets/recipe%20%2F?serverId=a');
        expect(resolveSelectedMachineCollectionKey('/settings/machines/presets/recipe%20%2F', { serverId: 'a' })).toBe('preset:a:recipe /');
        expect(resolveSelectedMachineCollectionKey('/settings/machines/presets/new', { serverId: 'a' })).toBe('presetDraft:a');
        // The Presets table is its own page, never read as a machine named "presets".
        expect(resolveSelectedMachineCollectionKey('/machines/presets', {})).toBe('presets');
        expect(buildMachineCollection({ groups: [group('a', [])], groupedByHome: false, presetsByServerId: { a: [preset] }, query: 'missing' }).presetSections[0]?.rows).toEqual([]);
    });
    it('keeps a paid pending resource reopenable without a Machine id, including unavailable cleanup', () => {
        const collection = buildMachineCollection({ groups: [group('a', []), group('b', [])], groupedByHome: true,
            managedByServerId: { a: [managed('pending', { cleanup: { disposition: 'unavailable', reason: 'plugin_removed' } })],
                b: [managed('pending', { homeId: 'home-b' })] } });
        const rows = collection.sections.flatMap(section => section.rows);
        expect(collection.count).toBe(2);
        expect(rows.map(machineCollectionRowKey)).toEqual(['managed:a:pending', 'managed:b:pending']);
        expect(rows.map(row => machineCollectionHref(row))).toEqual(['/settings/machines/managed/pending?serverId=a', '/settings/machines/managed/pending?serverId=b']);
        expect(rows[0]).toMatchObject({ kind: 'managed', managedId: 'pending', title: 'Build box' });
        expect(rows[0]).not.toHaveProperty('machineId');
        expect(isMachineCollectionRowSelected('managed:a:pending', rows[0]!)).toBe(true);
        expect(isMachineCollectionRowSelected('managed:a:pending', rows[1]!)).toBe(false);
        expect(isMachineCollectionRowSelected('managed::pending', rows[0]!)).toBe(false);
    });

    it('filters managed names and hands enrolled rows to the ordinary owner without duplicating a Machine', () => {
        const collection = buildMachineCollection({ groups: [group('a', [machine('joined', { displayName: 'Build box' })])], groupedByHome: false,
            managedByServerId: { a: [managed('pending', { enrolledMachineId: 'joined' }), managed('other', { launch: { ...managed('other').launch, name: 'Other' } })] }, query: 'BUILD' });
        expect(collection.count).toBe(1);
        expect(collection.sections.flatMap(section => section.rows.map(row => machineCollectionHref(row)))).toEqual(['/settings/machines/joined?serverId=a']);
        const waitingForMachine = buildMachineCollection({ groups: [group('a', [])], groupedByHome: false,
            managedByServerId: { a: [managed('pending', { enrolledMachineId: 'joined' })] } });
        expect(machineCollectionHref(waitingForMachine.sections[0]!.rows[0]!)).toBe('/settings/machines/managed/pending?serverId=a');
        expect(machineCollectionHref(waitingForMachine.sections[0]!.rows[0]!, 'rail')).toBe('/machines/managed/pending?serverId=a');
    });
    it('drops the groups a typed query leaves empty, but keeps them all when nothing matches', () => {
        const input = { groups: [group('a', [machine('own', { displayName: 'Studio' })])], groupedByHome: false,
            managedByServerId: { a: [managed('pending', { launch: { ...managed('pending').launch, name: 'Build box' } })] } };
        const matched = buildMachineCollection({ ...input, query: 'build' });
        expect(matched.sections.map(section => section.rows.length)).toEqual([1]);
        // With no match anywhere, each group stays so the list can say so, instead of vanishing.
        expect(buildMachineCollection({ ...input, query: 'zzz' }).sections.length).toBeGreaterThan(1);
        expect(buildMachineCollection(input).sections.length).toBeGreaterThan(1);
    });
    it('groups accessible shared Machines under their real custodian without changing exact Home navigation', () => {
        const collection = buildMachineCollection({
            groups: [group('a', [machine('own'), machine('shared', {
                isShared: true, access: { custodian: { accountId: 'alice', displayName: 'Alice' },
                    role: 'use', resourceMode: 'plain', accessState: 'ready' },
            })])], groupedByHome: false,
        });
        expect(collection.sections).toHaveLength(2);
        expect(collection.sections[1]?.title).toBe(t('machines.destinations.shared', { team: 'Alice' }));
        expect(collection.sections[1]?.rows[0]).toMatchObject({ machineId: 'shared', serverId: 'a',
            ownership: t('machines.destinations.owner', { owner: 'Alice', platform: 'Linux' }) });
        expect(machineCollectionHref(collection.sections[1]!.rows[0]!)).toBe('/settings/machines/shared?serverId=a');
    });
    it('preserves Home scope when two Homes expose the same shared Machine identifier', () => {
        const shared = machine('shared', { isShared: true, access: {
            custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', resourceMode: 'plain', accessState: 'ready',
        } });
        const collection = buildMachineCollection({ groups: [group('a', [shared]), group('b', [shared])], groupedByHome: true });
        expect(new Set(collection.sections.map((section) => section.key)).size).toBe(2);
        expect(collection.sections[0]?.title).toContain('Home a');
        expect(collection.sections[1]?.title).toContain('Home b');
        expect(collection.sections.flatMap((section) => section.rows.map(row => machineCollectionHref(row)))).toEqual([
            '/settings/machines/shared?serverId=a', '/settings/machines/shared?serverId=b',
        ]);
    });
    it('lists one section, Your machines, for a single Home, named and sorted by what the user sees', () => {
        const collection = buildMachineCollection({
            groups: [group('a', [machine('m2', { host: 'zeta.local' }), machine('m1', { displayName: 'Alpha', platform: 'darwin' })])],
            groupedByHome: false,
            nowMs: 0,
        });
        expect(collection.count).toBe(2);
        expect(collection.sections).toHaveLength(1);
        // Labelled even alone (lab R): the list opens under Defaults, so its machines say whose they are.
        expect(collection.sections[0]?.title).toBe(t('machines.destinations.yours'));
        expect(collection.sections[0]?.rows.map((row) => [row.title, row.platformLabel])).toEqual([
            ['Alpha', 'macOS'],
            ['zeta.local', 'Linux'],
        ]);
    });

    it('groups by Home only when several Homes are visible, keeping empty Homes with their status', () => {
        const collection = buildMachineCollection({
            groups: [group('a', [machine('m1')]), group('b', [], { status: 'signedOut' })],
            groupedByHome: true,
            nowMs: 0,
        });
        expect(collection.sections.map((section) => [section.title, section.rows.length, section.status])).toEqual([
            ['Home a', 1, 'idle'],
            ['Home b', 0, 'signedOut'],
        ]);
    });

    it('tells two machines with the same name apart in the list', () => {
        const collection = buildMachineCollection({
            groups: [group('s1', [
                machine('f98b860d-63e0', { displayName: 'lima-happier-fresh', host: 'lima-happier-fresh' }),
                machine('0c1d2e3f-9999', { displayName: 'lima-happier-fresh', host: 'lima-happier-fresh' }),
            ])],
            groupedByHome: false,
        });
        const titles = collection.sections[0]!.rows.map((row) => row.title);
        expect(new Set(titles).size).toBe(2);
    });

    it('opens on the machines that can work: online first, then the rest, each by name (lab R)', () => {
        const nowMs = 1_000_000_000;
        const collection = buildMachineCollection({
            groups: [group('a', [
                machine('m-a', { displayName: 'Atlas', active: false, activeAt: 1 }),
                machine('m-z', { displayName: 'Zephyr', active: true, activeAt: nowMs }),
                machine('m-b', { displayName: 'Birch', active: false, activeAt: 1 }),
                machine('m-m', { displayName: 'Maple', active: true, activeAt: nowMs }),
            ])],
            groupedByHome: false,
            nowMs,
        });
        expect(collection.sections[0]!.rows.map(row => [row.title, row.online])).toEqual([
            ['Maple', true], ['Zephyr', true], ['Atlas', false], ['Birch', false],
        ]);
    });

    it('keeps the part that tells two same-named machines apart separate from the name, for a one-line row', () => {
        const collection = buildMachineCollection({
            groups: [group('s1', [
                machine('f98b860d-63e0', { displayName: 'lima-happier-fresh', host: 'lima-happier-fresh' }),
                machine('0c1d2e3f-9999', { displayName: 'lima-happier-fresh', host: 'lima-happier-fresh' }),
                machine('solo', { displayName: 'Studio' }),
            ])],
            groupedByHome: false,
        });
        const rows = collection.sections[0]!.rows;
        expect(rows.map(row => [row.titleParts.name, row.titleParts.hint, row.title])).toEqual([
            ['lima-happier-fresh', '0c1d', 'lima-happier-fresh · 0c1d'],
            ['lima-happier-fresh', 'f98b', 'lima-happier-fresh · f98b'],
            ['Studio', null, 'Studio'],
        ]);
    });

    it("reads each row's presence line from the shared presence owner", () => {
        const collection = buildMachineCollection({
            groups: [group('s1', [machine('m-1', { displayName: 'Studio', active: false, activeAt: 1 })])],
            groupedByHome: false,
        });
        expect(collection.sections[0]!.rows[0]!.presence).toMatch(/Offline/);
    });

    it('lists a machine whose details cannot be read as locked, never by its id', () => {
        const collection = buildMachineCollection({
            groups: [group('s1', [machine('f98b860d-63e0', { metadata: null,
                availability: { kind: 'locked', reason: 'encryption_material_unavailable' } })])],
            groupedByHome: false,
        });
        const row = collection.sections[0]!.rows[0]!;
        expect(row.title).toBe(t('machine.lockedMachine'));
        expect(row.title).not.toContain('f98b');
    });

    it('gives a locked machine the reason it cannot be read', () => {
        const collection = buildMachineCollection({
            groups: [group('s1', [{
                ...machine('f98b860d-63e0'),
                metadata: null,
                availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
            } as unknown as Machine])],
            groupedByHome: false,
        });
        expect(collection.sections[0]!.rows[0]!.reason).toBe(t('machine.lockedReason.missingKey'));
    });

    it('filters by name or host when a query is typed', () => {
        const collection = buildMachineCollection({
            groups: [group('a', [machine('m1', { displayName: 'Build box', host: 'ci.internal' }), machine('m2', { host: 'laptop.local' })])],
            groupedByHome: false,
            query: 'CI',
            nowMs: 0,
        });
        expect(collection.sections[0]?.rows.map((row) => row.machineId)).toEqual(['m1']);
    });
});

describe('machine collection navigation', () => {
    const collection = buildMachineCollection({
        groups: [group('a', [machine('m1', { displayName: 'Alpha' }), machine('m2', { displayName: 'Beta' })])],
        groupedByHome: false,
        nowMs: 0,
    });

    it('opens a machine inside the collection, scoped to its Home', () => {
        expect(machineCollectionHref({ machineId: 'm 1', serverId: 'srv/a' })).toBe('/settings/machines/m%201?serverId=srv%2Fa');
    });

    it('builds every machine-page link inside the door it was opened from', () => {
        expect(machinesIndexHref('rail')).toBe('/machines');
        expect(machinesIndexHref('settings')).toBe('/settings/machines');
        expect(machinePageHref({ door: 'rail', target: { machineId: 'm 1', serverId: 'srv/a' } })).toBe('/machines/m%201?serverId=srv%2Fa');
        expect(machinePageHref({ door: 'settings', target: { machineId: 'm1' }, page: 'doctor' })).toBe('/settings/machines/m1/doctor');
        // An explicit Overview link overrides the person's remembered Machine tab.
        expect(machinePageHref({ door: 'rail', target: { machineId: 'm1', serverId: 'a' }, tab: { id: 'overview' } })).toBe('/machines/m1?serverId=a&tab=overview');
        expect(machineCollectionHref({ machineId: 'm1', serverId: 'a' }, 'rail')).toBe('/machines/m1?serverId=a');
        expect(machineCollectionHref({ kind: 'managed', managedId: 'p', serverId: 'a' }, 'rail')).toBe('/machines/managed/p?serverId=a');
        expect(machineCollectionHref({ kind: 'managed', managedId: 'p', enrolledMachineId: 'm1', serverId: 'a' }, 'rail')).toBe('/machines/m1?serverId=a');
        // Configuration (presets) has one home: the Settings door.
        expect(machineCollectionHref({ kind: 'preset', presetId: 'r', serverId: 'a' }, 'rail')).toBe('/settings/machines/presets/r?serverId=a');
    });

    it('selects the row the route names', () => {
        expect(resolveSelectedMachineCollectionKey('/settings/machines/managed/pending%20id', { serverId: 'a' })).toBe('managed:a:pending id');
        expect(resolveSelectedMachineCollectionKey('/settings/machines/m2', { serverId: 'a' })).toBe('machine:a:m2');
        expect(resolveSelectedMachineCollectionKey('/settings/machines/m2', {})).toBe('machine::m2');
        expect(resolveSelectedMachineCollectionKey('/settings/machines/this-computer', {})).toBe('thisComputer');
        expect(resolveSelectedMachineCollectionKey('/settings/machines/defaults', {})).toBe('defaults');
        expect(resolveSelectedMachineCollectionKey('/settings/machines/pools/p1', { serverId: 'a' })).toBe('pool:a:p1');
        expect(resolveSelectedMachineCollectionKey('/settings/machines/pools/new', { serverId: 'a' })).toBe('poolDraft:a');
        // The machine being added is the collection's draft row (lab M4).
        expect(resolveSelectedMachineCollectionKey('/settings/machines/add', {})).toBe('machineDraft');
        // Both doors' index routes select "All machines", the list's first row.
        expect(resolveSelectedMachineCollectionKey('/settings/machines', {})).toBe('allMachines');
        expect(resolveSelectedMachineCollectionKey('/machines', {})).toBe('allMachines');
        // A machine's sub-page keeps its machine selected, in either door.
        expect(resolveSelectedMachineCollectionKey('/machines/m2', { serverId: 'a' })).toBe('machine:a:m2');
        expect(resolveSelectedMachineCollectionKey('/machines/m2/terminal', { serverId: 'a' })).toBe('machine:a:m2');
        expect(resolveSelectedMachineCollectionKey('/settings/machines/m2/doctor', {})).toBe('machine::m2');
        expect(resolveSelectedMachineCollectionKey('/machines/managed/p', { serverId: 'a' })).toBe('managed:a:p');
        expect(resolveSelectedMachineCollectionKey('/machine/m2', {})).toBeNull();
    });
});
