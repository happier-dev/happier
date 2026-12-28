import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { createRenderCommitCounter, renderHook, useRenderCommitCounter } from '@/dev/testkit';
import { teamCredentialDisplayNameFixture, teamCredentialResourceFixture, teamCredentialViewerFixture, teamGroupFixture } from '@/dev/testkit/fixtures/teamFixtures';
import {
    NO_TEAM_CAPABILITIES_V1,
    teamDirectoryQueryKeyV1,
    teamGroupsQueryKeyV1,
    TeamCredentialResourceSummaryV1Schema,
    type TeamCredentialResourceCatalogEntryV1,
    type TeamSummaryV1,
} from '@happier-dev/protocol/teams';

import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createTeamAddress } from '@/sync/domains/teams/teamAddress';

import {
    applyTeamFailure,
    applyTeamGroupFailure,
    applyTeamGroupProjection,
    applyTeamGroupsFailure,
    applyTeamGroupsPage,
    applyTeamProjection,
    applyTeamCredentialResourceCatalog,
    applyTeamCredentialResourceCatalogFailure,
    beginTeamCredentialResourceCatalogLoad,
    applyTeamCredentialResource,
    applyTeamCredentialResourcesPage,
    applyTeamsDirectoryFailure,
    applyTeamsDirectoryPage,
    beginTeamsDirectoryLoad,
    beginTeamLoad,
    clearTeamsSnapshotsForServer,
    getTeamSnapshot,
    getTeamCredentialResourceCatalogSnapshot,
    getTeamCredentialResourceCatalogsSelectionKey,
    getTeamCredentialResourceSnapshot,
    getTeamCredentialResourcesSnapshot,
    getTeamGroupSnapshot,
    getTeamGroupsSnapshot,
    getTeamsDirectorySnapshot,
    getTeamsDirectorySnapshotsSelectionKey,
    invalidateTeamGroupsForTeam,
    invalidateTeamSnapshot,
    invalidateTeamCredentialResources,
    invalidateTeamsSnapshotsForServer,
    mayProviderHoldTeamCredential,
    readTeamCredentialResourceApprovalProjection,
    readTeamGroup,
    readTeamGroups,
    resetTeamsSnapshotsForTests,
    subscribeTeamsSnapshots,
} from './teamsSnapshots';

const scopeA = createServerAccountScope('home_a', 'acc_1')!;
const scopeAOther = createServerAccountScope('home_a', 'acc_2')!;
const scopeB = createServerAccountScope('home_b', 'acc_1')!;

const queryKey = teamDirectoryQueryKeyV1({ v: 1, scope: 'member', archived: 'active' });

// Two Homes that legitimately hold the same Team ID, which is the collision the
// Group readers have to keep apart.
const groupAddressA = createTeamAddress('home_a', 'team_1')!;
const groupAddressB = createTeamAddress('home_b', 'team_1')!;

function groupsQueryKey(teamId: string, archived: 'active' | 'archived'): string {
    return teamGroupsQueryKeyV1({ v: 1, teamId, archived });
}

function groupRow(id: string, overrides: Parameters<typeof teamGroupFixture>[0] = {}) {
    return teamGroupFixture({
        id,
        teamId: 'team_1',
        name: `Group ${id}`,
        memberCount: 0,
        ...overrides,
    });
}

function team(id: string, overrides: Partial<TeamSummaryV1> = {}): TeamSummaryV1 {
    return {
        id,
        name: `Team ${id}`,
        description: null,
        logo: null,
        archivedAt: null,
        recovery: null,
        policy: {
            v: 1,
            sessionCreationPolicy: 'team_default',
            externalSharingPolicy: 'team_admins_only',
            defaultSessionHistoryAccess: 'from_membership',
            admissionMode: 'invite_only',
            authenticationPolicy: null,
        },
        viewerRole: 'member',
        capabilities: NO_TEAM_CAPABILITIES_V1,
        admission: {
            historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' },
        },
        counts: null,
        ...overrides,
    };
}

afterEach(() => {
    resetTeamsSnapshotsForTests();
});

describe('teamsSnapshots', () => {
    it('seeds qualified Team data within the exact Account scope and leaves detail revalidation pending', () => {
        const row = team(groupAddressA.teamId, {
            capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
            authenticationQualification: { ok: true },
        });
        applyTeamsDirectoryPage({ scope: scopeA, queryKey, items: [row], observedAt: 10 });
        expect(getTeamSnapshot(scopeA, groupAddressA)).toMatchObject({
            status: 'ready', data: row, stale: true, lastObservedAt: 10,
        });
        expect(getTeamSnapshot(scopeAOther, groupAddressA)).toBeNull();

        beginTeamLoad(scopeA, groupAddressA);
        expect(getTeamSnapshot(scopeA, groupAddressA)).toMatchObject({ status: 'refreshing', data: row });
        const detail = team(row.id, { name: 'From the detail read' });
        applyTeamProjection({ scope: scopeA, address: groupAddressA, team: detail, observedAt: 11 });
        const currentDetail = getTeamSnapshot(scopeA, groupAddressA);
        expect(currentDetail).toMatchObject({ status: 'ready', data: detail, stale: false, lastObservedAt: 11 });
        applyTeamsDirectoryPage({ scope: scopeA, queryKey, items: [row], observedAt: 10 });
        expect(getTeamSnapshot(scopeA, groupAddressA)).toBe(currentDetail);
        expect(invalidateTeamSnapshot(scopeA, groupAddressA)).toBe(true);
        const invalidatedDetail = getTeamSnapshot(scopeA, groupAddressA);
        applyTeamsDirectoryPage({ scope: scopeA, queryKey, items: [row], observedAt: 12 });
        expect(getTeamSnapshot(scopeA, groupAddressA)).toBe(invalidatedDetail);
    });

    it('leaves in-flight detail and refused, legacy, or superseded directory rows out of detail seeding', () => {
        const qualified = { ok: true } as const;
        const viewable = { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true };
        beginTeamLoad(scopeA, groupAddressA);
        const inFlight = getTeamSnapshot(scopeA, groupAddressA);
        applyTeamsDirectoryPage({ scope: scopeA, queryKey, observedAt: 10, items: [
            team(groupAddressA.teamId, { capabilities: viewable, authenticationQualification: qualified }),
            team('refused', { capabilities: viewable,
                authenticationQualification: { ok: false, error: 'team_authentication_required' } }),
            team('legacy', { capabilities: viewable }),
            team('withheld', { authenticationQualification: qualified }),
        ] });
        expect(getTeamSnapshot(scopeA, groupAddressA)).toBe(inFlight);
        for (const teamId of ['refused', 'legacy', 'withheld']) {
            expect(getTeamSnapshot(scopeA, createTeamAddress(scopeA.serverId, teamId))).toBeNull();
        }
        applyTeamsDirectoryPage({ scope: scopeA, queryKey, observedAt: 11, current: false, items: [
            team('superseded', { capabilities: viewable, authenticationQualification: qualified }),
        ] });
        expect(getTeamSnapshot(scopeA, createTeamAddress(scopeA.serverId, 'superseded'))).toBeNull();
    });

    it('confirms deleting a Team key of which only the list for its users is held', () => {
        applyTeamCredentialResourceCatalog({ scope: scopeA, address: groupAddressA, observedAt: 1, resources: [{
            id: 'resource-1', teamId: groupAddressA.teamId, displayName: teamCredentialDisplayNameFixture('Resource'),
            resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
            sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [],
            sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.claude', localId: 'anthropic' } },
            sourceOwnerDisplayName: null,
        }] });
        const resource = readTeamCredentialResourceApprovalProjection(scopeA, 'resource-1');
        expect(resource?.teamId).toBe(groupAddressA.teamId);
        expect(mayProviderHoldTeamCredential(resource)).toBe(false);
    });

    it('publishes no content for repeated equal recipient catalog admissions at scale', () => {
        // Constructed scale from the brief; no real Account census is available to this lane.
        const resources = Array.from({ length: 400 }, (_, index): TeamCredentialResourceCatalogEntryV1 => ({
            id: `resource-${index}`, teamId: groupAddressA.teamId, displayName: teamCredentialDisplayNameFixture(`Resource ${index}`),
            resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null,
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
            sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [],
            sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.claude', localId: 'anthropic' } },
            sourceOwnerDisplayName: null,
        }));
        const publish = (rows: readonly TeamCredentialResourceCatalogEntryV1[], observedAt: number) =>
            applyTeamCredentialResourceCatalog({ scope: scopeA, address: groupAddressA, resources: rows, observedAt });
        publish(resources, 1);
        const baseline = getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)!.data!;
        const consumed: string[] = [];
        let selectedReads = 0;
        const releaseSelected = subscribeTeamsSnapshots(() => {
            selectedReads += 1;
            getTeamCredentialResourceCatalogsSelectionKey(scopeA, [{ address: groupAddressA }]);
        }, { scope: scopeA, credentialCatalogs: [{ address: groupAddressA }] });
        const release = subscribeTeamsSnapshots(() => {
            const name = getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)?.data?.[200]?.displayName;
            consumed.push(name?.content.t === 'plain' ? name.content.v : 'withdrawn');
        });
        try {
            for (let i = 0; i < 22; i += 1) publish(structuredClone(resources), i + 2);
            expect(consumed).toHaveLength(0);
            expect(selectedReads).toBe(0);
            expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)?.lastObservedAt).toBe(23);
            publish(resources.map((row, i) => i === 200 ? { ...row, displayName: teamCredentialDisplayNameFixture('Renamed') } : row), 24);
            expect(consumed).toEqual(['Renamed']);
            expect(selectedReads).toBe(1);
            expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)?.data?.[199]).toBe(baseline[199]);
            selectedReads = 0;
            for (let i = 0; i < 5; i += 1) applyTeamCredentialResourceCatalog({ scope: scopeB,
                address: groupAddressB, resources: [{ ...resources[0]!, displayName: teamCredentialDisplayNameFixture(`Foreign ${i}`) }], observedAt: i });
            expect(selectedReads).toBe(0);
            invalidateTeamsSnapshotsForServer(scopeA.serverId);
            expect(selectedReads).toBe(1);
            clearTeamsSnapshotsForServer(scopeA.serverId);
            expect(selectedReads).toBe(2);
            expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)).toBeNull();
            publish(resources, 100);
            const admitted = getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)!;
            // Entering refresh publishes its real progress fact once. Holding that
            // read must publish nothing else or revoke the admitted selection facts.
            beginTeamCredentialResourceCatalogLoad(scopeA, groupAddressA);
            const held = getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)!;
            consumed.length = 0;
            selectedReads = 0;
            for (let i = 0; i < 22; i += 1) beginTeamCredentialResourceCatalogLoad(scopeA, groupAddressA);
            expect(consumed).toHaveLength(0);
            expect(selectedReads).toBe(0);
            expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)).toBe(held);
            expect(held.status).toBe('refreshing');
            expect(held.data).toBe(admitted.data);
            expect(held.selectionCurrent).toBe(true);
            const retainedKeys = held.selectionCurrent ? held.data?.map(row => `${row.teamId}:${row.id}`) : [];
            expect(retainedKeys).toEqual(resources.map(row => `${row.teamId}:${row.id}`));
            applyTeamCredentialResourceCatalogFailure({ scope: scopeA, address: groupAddressA,
                error: { kind: 'forbidden', retryable: false } });
            expect(selectedReads).toBe(1);
            expect(consumed).toEqual(['withdrawn']);
            expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)?.data).toBeNull();
            expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)?.selectionCurrent).toBe(false);
        } finally { release(); releaseSelected(); }
    });

    it('keeps immutable Team binding identities across loading and real Team edits', () => {
        const address = createTeamAddress(scopeA.serverId, 'team_1')!;
        applyTeamProjection({ scope: scopeA, address, team: team(address.teamId), observedAt: 1 });
        const admitted = getTeamSnapshot(scopeA, address)!;
        beginTeamLoad({ ...scopeA }, { ...address });
        expect(getTeamSnapshot(scopeA, address)?.scope).toBe(admitted.scope);
        expect(getTeamSnapshot(scopeA, address)?.address).toBe(admitted.address);
        applyTeamProjection({ scope: { ...scopeA }, address: { ...address },
            team: team(address.teamId, { name: 'Renamed Team' }), observedAt: 2 });
        const edited = getTeamSnapshot(scopeA, address)!;
        expect(edited.data?.name).toBe('Renamed Team');
        expect(edited.scope).toBe(admitted.scope);
        expect(edited.address).toBe(admitted.address);
        applyTeamFailure({ scope: { ...scopeA }, address: { ...address }, error: { kind: 'unreachable', retryable: true } });
        expect(getTeamSnapshot(scopeA, address)?.scope).toBe(admitted.scope);
        expect(getTeamSnapshot(scopeA, address)?.address).toBe(admitted.address);
    });

    it('appends credential pages with linear identity reads while retaining existing rows and page order', () => {
        let identityReads = 0;
        const resource = (id: string) => ({
            ...teamCredentialResourceFixture({ id, teamId: groupAddressA.teamId }),
            // Instrument admitted data, not the owner: the cost contract counts
            // identity work for an overlapping page without timing the machine.
            get id() { identityReads += 1; return id; },
        });
        const previous = Array.from({ length: 400 }, (_, i) => resource(`resource-${i}`));
        const incoming = Array.from({ length: 100 }, (_, i) => resource(`resource-${350 + i}`));
        const viewer = teamCredentialViewerFixture();
        applyTeamCredentialResourcesPage({
            scope: scopeA, address: groupAddressA, resources: previous,
            viewer, observedAt: 1, nextCursor: 'next',
        });
        identityReads = 0;
        applyTeamCredentialResourcesPage({
            scope: scopeA, address: groupAddressA, resources: incoming,
            viewer, observedAt: 2, append: true,
        });
        const appendIdentityReads = identityReads;
        const snapshot = getTeamCredentialResourcesSnapshot(scopeA, groupAddressA);
        expect(snapshot?.data?.map((row) => row.id)).toEqual(
            Array.from({ length: 450 }, (_, i) => `resource-${i}`),
        );
        expect(snapshot?.data?.[350]).toBe(previous[350]);
        expect(snapshot?.data?.[400]).toBe(incoming[50]);
        expect(snapshot?.lastObservedAt).toBe(2);
        expect(snapshot?.nextCursor).toBeNull();
        expect(appendIdentityReads).toBeLessThanOrEqual(8 * (previous.length + incoming.length));
    });

    it('does not render unchanged list data on repeated admissions, but publishes changed rows and order', async () => {
        const rows = Array.from({ length: 400 }, (_, i) => team(`team-${i}`));
        const publish = (items: readonly TeamSummaryV1[], observedAt: number) => applyTeamsDirectoryPage({
            scope: scopeA, queryKey, items, observedAt,
        });
        publish(rows, 1);
        const getData = () => getTeamsDirectorySnapshot(scopeA, queryKey)?.data;
        const counter = createRenderCommitCounter();
        const rendered = await renderHook(() => {
            useRenderCommitCounter(counter);
            React.useSyncExternalStore(subscribeTeamsSnapshots,
                () => getTeamsDirectorySnapshotsSelectionKey([scopeA], [queryKey]));
            return getData();
        });
        counter.reset();
        const baseline = rendered.getCurrent();
        for (let i = 0; i < 5; i += 1) {
            await act(async () => publish(structuredClone(rows), i + 2));
        }
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        expect(rendered.getCurrent()).toBe(baseline);
        const renamed = rows.map((row, i) => i === 200 ? { ...row, name: 'Renamed' } : row);
        await act(async () => publish(renamed, 7));
        expect(counter.read()).toEqual({ renders: 1, commits: 1 });
        expect(rendered.getCurrent()?.[200]?.name).toBe('Renamed');
        expect(rendered.getCurrent()?.[199]).toBe(baseline?.[199]);
        await act(async () => publish([...renamed].reverse(), 8));
        expect(rendered.getCurrent()?.[0]?.id).toBe('team-399');
        await act(async () => publish([], 9));
        counter.reset();
        await act(async () => publish([], 10));
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        // Metadata is a distinct freshness fact, even when the admitted rows are equal.
        expect(getTeamsDirectorySnapshot(scopeA, queryKey)?.lastObservedAt).toBe(10);
        await rendered.unmount();
    });

    it('retains the recipient-safe credential catalog beside administration rows', async () => {
        const catalogEntry: TeamCredentialResourceCatalogEntryV1 = {
            id: 'shared-1',
            teamId: 'team_1',
            displayName: teamCredentialDisplayNameFixture('Shared model'),
            resourceRevision: 3,
            readiness: { kind: 'available' },
            recoveryAction: null,
            mayBroker: true,
            mayReceiveDirect: false,
            directMaterialState: 'never_delivered',
            sessionUsePolicy: 'personal_allowed',
            providerModels: [],
            connectedServiceSelections: [],
            sourcePresentation: {
                kind: 'connected_service',
                service: { pluginId: 'happier.agent.claude', localId: 'anthropic' },
            },
            sourceOwnerDisplayName: null,
        };
        const resource = TeamCredentialResourceSummaryV1Schema.parse({
            id: 'resource-1', teamId: 'team_1', custodianAccountId: 'owner',
            displayName: teamCredentialDisplayNameFixture('Managed credential'), enabled: true, revision: 1,
            deliveryPolicy: { preferredAllowedModes: ['brokered'] }, sessionUsePolicy: 'personal_allowed',
            source: {
                v: 1, kind: 'provider_connection', connectionId: 'connection-1',
                connectionSecurityFingerprint: 'connection-security:v1:test', credentialSlotId: 'api-key',
            },
            sourcePresentation: {
                kind: 'provider',
                provider: {
                    identity: { pluginId: 'happier.provider.test', localId: 'provider' },
                    definitionRevision: 1,
                },
            },
            requestPolicy: null, brokerPlacement: null, allMembersAllowedRoutes: null,
            groupGrants: [], memberGrants: [], readiness: { kind: 'available' }, recoveryAction: null,
            brokerPresentation: {
                selectedTarget: null,
                eligibleTargets: [],
                selectedPool: null,
                eligiblePools: [],
            },
            createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
        });

        applyTeamCredentialResourcesPage({
            scope: scopeA,
            address: groupAddressA,
            resources: [resource],
            viewer: { manageCredentials: true, offerOwnCredential: true },
            observedAt: 80,
        });
        applyTeamCredentialResourceCatalog({
            scope: scopeA,
            address: groupAddressA,
            resources: [catalogEntry],
            observedAt: 80,
        });
        const application = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            implementationIdentity: { pluginId: 'happier.provider.test', localId: 'test' },
            endpointTemplateId: 'responses', protocol: 'openai-responses',
        } as const;
        applyTeamCredentialResourceCatalog({ scope: scopeA, address: groupAddressA, application,
            resources: [{ ...catalogEntry, displayName: teamCredentialDisplayNameFixture('Application catalog') }], observedAt: 81 });
        applyTeamCredentialResource({
            scope: scopeA,
            address: groupAddressA,
            resource,
            observedAt: 80,
        });

        const snapshot = getTeamCredentialResourcesSnapshot(scopeA, groupAddressA);
        const listData = snapshot?.data;
        const catalogSnapshot = getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA);
        expect(snapshot?.data).toEqual([resource]);
        expect(catalogSnapshot?.data).toEqual([catalogEntry]);
        const demands = [{ address: groupAddressA }];
        const counter = createRenderCommitCounter();
        const picker = await renderHook(() => {
            useRenderCommitCounter(counter);
            return React.useSyncExternalStore(subscribeTeamsSnapshots,
                () => getTeamCredentialResourceCatalogsSelectionKey(scopeA, demands));
        });
        counter.reset();
        for (let observedAt = 81; observedAt <= 102; observedAt += 1) {
            await act(async () => applyTeamCredentialResourceCatalog({ scope: scopeA, address: groupAddressA,
                resources: [structuredClone(catalogEntry)], observedAt }));
        }
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)?.lastObservedAt).toBe(102);
        await act(async () => applyTeamCredentialResourceCatalog({ scope: scopeA, address: groupAddressA,
            resources: [{ ...catalogEntry, displayName: teamCredentialDisplayNameFixture('Renamed without clock advance') }], observedAt: 102 }));
        expect(counter.read()).toEqual({ renders: 1, commits: 1 });
        await picker.unmount();
        expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA, application)?.data?.[0]?.displayName)
            .toEqual(teamCredentialDisplayNameFixture('Application catalog'));
        expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA,
            { ...application, endpointTemplateId: 'other-endpoint' })).toBeNull();

        const failCatalog = (kind: 'unknown' | 'unreachable') => applyTeamCredentialResourceCatalogFailure({
            scope: scopeA, address: groupAddressA, application, error: { kind, retryable: true },
        });
        failCatalog('unknown');
        expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA, application)).toMatchObject({
            status: 'error', stale: true, selectionCurrent: true, reachability: 'unknown',
        });
        failCatalog('unreachable');
        expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA, application)?.selectionCurrent).toBe(false);
        beginTeamCredentialResourceCatalogLoad(scopeA, groupAddressA, application);
        failCatalog('unknown');
        // A failed reconnect read cannot revive selection withdrawn by an actual Home loss.
        expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA, application)?.selectionCurrent).toBe(false);
        applyTeamCredentialResourceCatalog({ scope: scopeA, address: groupAddressA, application,
            resources: [{ ...catalogEntry, displayName: teamCredentialDisplayNameFixture('Application catalog') }], observedAt: 82 });
        expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA, application)?.selectionCurrent).toBe(true);

        invalidateTeamCredentialResources(scopeA, groupAddressA, resource.id);
        expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA)?.stale).toBe(true);
        expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA, application)?.stale).toBe(true);
        failCatalog('unknown');
        expect(getTeamCredentialResourceCatalogSnapshot(scopeA, groupAddressA, application)?.selectionCurrent).toBe(false);
        expect(getTeamCredentialResourcesSnapshot(scopeA, groupAddressA)?.data).toBe(listData);
        expect(getTeamCredentialResourcesSnapshot(scopeA, groupAddressA)?.stale).toBe(true);
        expect(getTeamCredentialResourceSnapshot(scopeA, groupAddressA, resource.id)).toMatchObject({
            data: resource,
            stale: true,
        });
    });

    it('publishes a directory page under one exact server-Account scope', () => {
        applyTeamsDirectoryPage({
            scope: scopeA,
            queryKey,
            items: [team('t1')],
            nextCursor: null,
            observedAt: 10,
        });

        expect(getTeamsDirectorySnapshot(scopeA, queryKey)?.data).toEqual([team('t1')]);
        // A second Account on the same Home sees different Teams and roles.
        expect(getTeamsDirectorySnapshot(scopeAOther, queryKey)).toBeNull();
        expect(getTeamsDirectorySnapshot(scopeB, queryKey)).toBeNull();
    });

    it('keeps identical Team IDs on two Homes as separate detail rows', () => {
        const addressA = createTeamAddress('home_a', 'shared_id')!;
        const addressB = createTeamAddress('home_b', 'shared_id')!;

        applyTeamProjection({ scope: scopeA, address: addressA, team: team('shared_id', { name: 'A team' }), observedAt: 1 });
        applyTeamProjection({ scope: scopeB, address: addressB, team: team('shared_id', { name: 'B team' }), observedAt: 2 });

        expect(getTeamSnapshot(scopeA, addressA)?.data?.name).toBe('A team');
        expect(getTeamSnapshot(scopeB, addressB)?.data?.name).toBe('B team');
    });

    it('reuses the object of a Team whose content did not change across a refresh', () => {
        applyTeamsDirectoryPage({
            scope: scopeA,
            queryKey,
            items: [team('t1'), team('t2')],
            nextCursor: null,
            observedAt: 10,
        });
        const first = getTeamsDirectorySnapshot(scopeA, queryKey)?.data ?? [];

        applyTeamsDirectoryPage({
            scope: scopeA,
            queryKey,
            items: [team('t1'), team('t2', { name: 'Renamed' })],
            nextCursor: null,
            observedAt: 11,
        });
        const second = getTeamsDirectorySnapshot(scopeA, queryKey)?.data ?? [];

        // The untouched Team keeps its identity so its row does not rerender.
        expect(second[0]).toBe(first[0]);
        expect(second[1]).not.toBe(first[1]);
        expect(second[1]?.name).toBe('Renamed');
    });

    it('appends a page while preserving the identity of already rendered Teams', () => {
        applyTeamsDirectoryPage({
            scope: scopeA,
            queryKey,
            items: [team('t1')],
            nextCursor: 'cursor-1',
            observedAt: 10,
        });
        const firstPage = getTeamsDirectorySnapshot(scopeA, queryKey)?.data ?? [];

        applyTeamsDirectoryPage({
            scope: scopeA,
            queryKey,
            items: [team('t2')],
            nextCursor: null,
            observedAt: 11,
            append: true,
        });

        const snapshot = getTeamsDirectorySnapshot(scopeA, queryKey);
        expect(snapshot?.data?.map((entry) => entry.id)).toEqual(['t1', 't2']);
        expect(snapshot?.data?.[0]).toBe(firstPage[0]);
        expect(snapshot?.nextCursor).toBeNull();
    });

    it('keeps the last directory visible and stale when a refresh fails', () => {
        applyTeamsDirectoryPage({
            scope: scopeA,
            queryKey,
            items: [team('t1')],
            nextCursor: null,
            observedAt: 20,
        });

        applyTeamsDirectoryFailure({
            scope: scopeA,
            queryKey,
            error: { kind: 'unreachable', retryable: true },
        });

        const snapshot = getTeamsDirectorySnapshot(scopeA, queryKey);
        expect(snapshot?.status).toBe('error');
        // Never flash an empty Teams list over data the user was reading.
        expect(snapshot?.data).toEqual([team('t1')]);
        expect(snapshot?.stale).toBe(true);
        expect(snapshot?.reachability).toBe('unreachable');
    });

    it('withdraws retained Team authority after an authoritative refusal', () => {
        const address = createTeamAddress('home_a', 'team_1')!;
        const groupQueryKey = groupsQueryKey('team_1', 'active');
        applyTeamsDirectoryPage({
            scope: scopeA,
            queryKey,
            items: [team('team_1')],
            nextCursor: 'more',
            observedAt: 20,
        });
        applyTeamProjection({ scope: scopeA, address, team: team('team_1'), observedAt: 21 });
        applyTeamGroupsPage({
            scope: scopeA,
            address,
            queryKey: groupQueryKey,
            items: [groupRow('group_1')],
            nextCursor: 'more',
            observedAt: 22,
        });
        applyTeamGroupProjection({
            scope: scopeA,
            address,
            group: groupRow('group_1'),
            observedAt: 23,
        });

        const refusal = { kind: 'forbidden' as const, retryable: false };
        applyTeamsDirectoryFailure({ scope: scopeA, queryKey, error: refusal });
        applyTeamFailure({ scope: scopeA, address, error: refusal });
        applyTeamGroupsFailure({ scope: scopeA, address, queryKey: groupQueryKey, error: refusal });
        applyTeamGroupFailure({ scope: scopeA, address, groupId: 'group_1', error: refusal });

        expect(getTeamsDirectorySnapshot(scopeA, queryKey)).toMatchObject({
            data: null,
            nextCursor: null,
            lastObservedAt: null,
            stale: false,
            error: refusal,
        });
        expect(getTeamSnapshot(scopeA, address)).toMatchObject({
            data: null,
            lastObservedAt: null,
            stale: false,
            error: refusal,
        });
        expect(getTeamGroupsSnapshot(scopeA, address, groupQueryKey)).toMatchObject({
            data: null,
            nextCursor: null,
            lastObservedAt: null,
            stale: false,
            error: refusal,
        });
        expect(getTeamGroupSnapshot(scopeA, address, 'group_1')).toMatchObject({
            data: null,
            lastObservedAt: null,
            stale: false,
            error: refusal,
        });
    });

    it('shows a refresh over existing rows rather than a blank loading state', () => {
        applyTeamsDirectoryPage({
            scope: scopeA,
            queryKey,
            items: [team('t1')],
            nextCursor: null,
            observedAt: 30,
        });

        beginTeamsDirectoryLoad(scopeA, queryKey);

        const snapshot = getTeamsDirectorySnapshot(scopeA, queryKey);
        expect(snapshot?.status).toBe('refreshing');
        expect(snapshot?.data).toEqual([team('t1')]);
    });

    it('invalidates only the wakened Home and leaves other Homes untouched', () => {
        applyTeamsDirectoryPage({ scope: scopeA, queryKey, items: [team('t1')], nextCursor: null, observedAt: 40 });
        applyTeamsDirectoryPage({ scope: scopeB, queryKey, items: [team('t9')], nextCursor: null, observedAt: 41 });
        const untouched = getTeamsDirectorySnapshot(scopeB, queryKey);

        expect(invalidateTeamsSnapshotsForServer('home_a')).toBe(true);

        expect(getTeamsDirectorySnapshot(scopeA, queryKey)?.stale).toBe(true);
        expect(getTeamsDirectorySnapshot(scopeB, queryKey)).toBe(untouched);
    });

    it('drops every Account row for one Home on sign-out', () => {
        const addressA = createTeamAddress('home_a', 't1')!;
        applyTeamsDirectoryPage({ scope: scopeA, queryKey, items: [team('t1')], nextCursor: null, observedAt: 50 });
        applyTeamProjection({ scope: scopeAOther, address: addressA, team: team('t1'), observedAt: 51 });
        applyTeamsDirectoryPage({ scope: scopeB, queryKey, items: [team('t9')], nextCursor: null, observedAt: 52 });

        clearTeamsSnapshotsForServer('home_a');

        expect(getTeamsDirectorySnapshot(scopeA, queryKey)).toBeNull();
        expect(getTeamSnapshot(scopeAOther, addressA)).toBeNull();
        expect(getTeamsDirectorySnapshot(scopeB, queryKey)?.data).toEqual([team('t9')]);
    });

    it('reads a Group label from the sequence a surface already loaded', () => {
        applyTeamGroupsPage({
            scope: scopeA,
            address: groupAddressA,
            queryKey: groupsQueryKey('team_1', 'active'),
            items: [groupRow('g1'), groupRow('g2', { name: 'Designers' })],
            nextCursor: null,
            observedAt: 70,
        });

        // A row that only needs a name must not force a detail read of its own,
        // which is the whole reason this reader exists.
        expect(readTeamGroup(scopeA, groupAddressA, 'g2')?.name).toEqual(groupRow('g2', { name: 'Designers' }).name);
        expect(readTeamGroups(scopeA, groupAddressA, 'active')?.map((row) => row.id))
            .toEqual(['g1', 'g2']);
        // The archived sequence is a different projection, not a filter of this one.
        expect(readTeamGroups(scopeA, groupAddressA, 'archived')).toBeNull();
    });

    it('prefers a Group detail read over the sequence copy of the same Group', () => {
        applyTeamGroupsPage({
            scope: scopeA,
            address: groupAddressA,
            queryKey: groupsQueryKey('team_1', 'active'),
            items: [groupRow('g1', { name: 'Stale name' })],
            nextCursor: null,
            observedAt: 71,
        });
        applyTeamGroupProjection({
            scope: scopeA,
            address: groupAddressA,
            group: groupRow('g1', { name: 'Renamed' }),
            observedAt: 72,
        });

        expect(readTeamGroup(scopeA, groupAddressA, 'g1')?.name).toEqual(groupRow('g1', { name: 'Renamed' }).name);
    });

    it('finds a Group that only the archived sequence holds', () => {
        applyTeamGroupsPage({
            scope: scopeA,
            address: groupAddressA,
            queryKey: groupsQueryKey('team_1', 'archived'),
            items: [groupRow('g9', { name: 'Retired', archivedAt: 5 })],
            nextCursor: null,
            observedAt: 73,
        });

        // An archived Group still names itself on a Session row that referenced
        // it, so a label reader that only looked at active rows would blank it.
        expect(readTeamGroup(scopeA, groupAddressA, 'g9')?.name).toEqual(groupRow('g9', { name: 'Retired' }).name);
    });

    it('keeps returning a stale Group label rather than blanking it during a refresh', () => {
        applyTeamGroupsPage({
            scope: scopeA,
            address: groupAddressA,
            queryKey: groupsQueryKey('team_1', 'active'),
            items: [groupRow('g1', { name: 'Developers' })],
            nextCursor: null,
            observedAt: 74,
        });
        expect(invalidateTeamGroupsForTeam(scopeA, groupAddressA)).toBe(true);

        // A stale name is the last thing the Home actually said; dropping it
        // while a refresh runs would be less truthful than showing it.
        expect(readTeamGroup(scopeA, groupAddressA, 'g1')?.name).toEqual(groupRow('g1', { name: 'Developers' }).name);
        expect(readTeamGroups(scopeA, groupAddressA, 'active')).toHaveLength(1);
    });

    it('never reads another Home or Account rows for the same Team and Group ID', () => {
        applyTeamGroupsPage({
            scope: scopeA,
            address: groupAddressA,
            queryKey: groupsQueryKey('team_1', 'active'),
            items: [groupRow('g1', { name: 'Home A group' })],
            nextCursor: null,
            observedAt: 75,
        });

        expect(readTeamGroup(scopeB, groupAddressB, 'g1')).toBeNull();
        expect(readTeamGroup(scopeAOther, groupAddressA, 'g1')).toBeNull();
        expect(readTeamGroups(scopeB, groupAddressB, 'active')).toBeNull();
        // A scope-qualified reader with nothing to qualify has no rows to answer with.
        expect(readTeamGroups(null, groupAddressA, 'active')).toBeNull();
        expect(readTeamGroup(scopeA, groupAddressA, '')).toBeNull();
    });

    it('keeps directory listeners quiet for another slice or Account', () => {
        const listener = vi.fn();
        const unsubscribe = subscribeTeamsSnapshots(listener, { scopes: [scopeA], slices: ['directory'] });
        applyTeamGroupsPage({ scope: scopeA, address: groupAddressA, queryKey: groupsQueryKey('team_1', 'active'),
            items: [groupRow('g1')], nextCursor: null, observedAt: 60 });
        applyTeamsDirectoryPage({ scope: scopeAOther, queryKey, items: [team('t1')], nextCursor: null, observedAt: 60 });
        expect(listener).not.toHaveBeenCalled();
        applyTeamsDirectoryPage({ scope: scopeA, queryKey, items: [team('t1')], nextCursor: null, observedAt: 60 });
        expect(listener).toHaveBeenCalledOnce();
        unsubscribe();
    });

    it('notifies a detail subscriber when a directory page seeds that detail', () => {
        const observed = vi.fn(() => getTeamSnapshot(scopeA, groupAddressA));
        const release = subscribeTeamsSnapshots(observed, { scopes: [scopeA], slices: ['team'] });
        const row = team(groupAddressA.teamId, {
            authenticationQualification: { ok: true },
            capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
        });
        applyTeamsDirectoryPage({ scope: scopeA, queryKey, items: [row], observedAt: 1 });
        applyTeamsDirectoryPage({ scope: scopeA, queryKey, items: [row], observedAt: 2 });

        expect(observed).toHaveBeenCalledOnce();
        expect(observed.mock.results[0]?.value).toMatchObject({ data: row });
        release();
    });

    it('notifies subscribers once per published change', () => {
        const listener = vi.fn();
        const unsubscribe = subscribeTeamsSnapshots(listener);

        applyTeamsDirectoryPage({ scope: scopeA, queryKey, items: [team('t1')], nextCursor: null, observedAt: 60 });
        expect(listener).toHaveBeenCalledTimes(1);

        // A wake that changes nothing must not wake every subscriber.
        expect(invalidateTeamsSnapshotsForServer('home_b')).toBe(false);
        expect(listener).toHaveBeenCalledTimes(1);

        unsubscribe();
        applyTeamsDirectoryPage({ scope: scopeA, queryKey, items: [team('t1')], nextCursor: null, observedAt: 61 });
        expect(listener).toHaveBeenCalledTimes(1);
    });
});
