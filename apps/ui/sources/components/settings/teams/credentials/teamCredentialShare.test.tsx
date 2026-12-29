import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, PrivateLabelRecipientCensusResponseV1Schema } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import type { TeamCredentialResourceSummaryV1, TeamCredentialSourceCandidateV1 } from '@happier-dev/protocol/teams';

import { collectRenderedTestIds, renderScreen, standardCleanup, teamCapabilitiesFixture, teamCredentialPoolProfileFixture, teamCredentialResourceFixture, teamCredentialSourceCandidateFixture, teamCredentialViewerFixture, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import type { TeamCredentialShareAvailability, TeamCredentialShareState } from '@/sync/domains/teams/teamCredentialShareContract';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The person's encrypted record on this device. The Action's own writer runs for real above it, so every refusal
 * here is the writer's answer, never the Home's.
 */
const record = vi.hoisted(() => ({
    availability: { kind: 'ready' } as TeamCredentialShareAvailability,
    states: {} as Record<string, TeamCredentialShareState>,
    unreadable: false,
    host: 'e2ee' as 'needs_key' | 'e2ee',
    failing: null as null | 'read' | 'write',
    row: { value: null as unknown, version: 0 },
}));
// test-policy-boundary: the record is end-to-end encrypted Account storage; its reader needs the Account's key.
vi.mock('@/sync/ops/teams/teamCredentialShareRecord', async () => {
    const { createTeamCredentialShareStoreV1 } = await import('@happier-dev/protocol/teams/credentials/shareRecordV1');
    const store = createTeamCredentialShareStoreV1({
        read: async () => { if (record.failing === 'read') throw new Error('unreadable'); return record.row; },
        compareAndSet: async (value, version) => {
            if (record.failing === 'write') throw new Error('unwritable');
            if (version !== record.row.version) return { success: false, ...record.row };
            record.row = { value, version: version + 1 };
            return { success: true, version: record.row.version };
        },
    });
    return {
        readTeamCredentialShareAvailability: async () => record.availability,
        readTeamCredentialShareStates: async (_scope: unknown, resources: readonly { id: string }[]) => {
            if (record.unreadable) throw new Error('unreadable');
            return new Map(resources.map(({ id }) => [id, record.states[id] ?? { kind: 'shared', recorded: null }]));
        },
        openTeamCredentialShareRecord: async () => record.host === 'needs_key' ? { mode: 'needs_key' }
            : { mode: 'e2ee', accountId: 'account-ada', store },
    };
});

const routerPush = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());
const providerHarness = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(providerHarness);
installSettingsViewCommonModuleMocks({
    router: async () => ({
        useRouter: () => ({ push: routerPush, back: vi.fn(), replace: routerReplace }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ renderCustomModals: true, confirmResult: true }).module;
    },
    storage: 'real',
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const restoreActionExecutorLoader = await (await import('@/dev/testkit/harness/actionHomesHttpHarness')).installRealActionExecutorModuleLoader();
await import('@/components/approvals/ActionConfirmationReview');
afterAll(restoreActionExecutorLoader);
const { createMachineAdministrationTargetSelectionMock, installMachineAdministrationTargetSelectionBoundary } = await import('@/dev/testkit/mocks/machineAdministrationTargetSelection');
const administrationTarget = createMachineAdministrationTargetSelectionMock();
installMachineAdministrationTargetSelectionBoundary(administrationTarget);
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { Modal, ModalProvider } = await import('@/modal');
const { TeamCredentialCreateScreen } = await import('./TeamCredentialCreateScreen');
const { TeamCredentialDetailScreen } = await import('./TeamCredentialDetailScreen');
const { TeamCredentialEditScreen } = await import('./TeamCredentialEditScreen');
const { TeamCredentialsScreen } = await import('./TeamCredentialsScreen');

const LIST_PATH = '/v1/teams/credential-resources/list';
const GET_PATH = '/v1/teams/credential-resources/get';
const SOURCES_PATH = '/v1/teams/credential-resources/sources/list';
const CREATE_PATH = '/v1/teams/credential-resources/create';
const UPDATE_PATH = '/v1/teams/credential-resources/update';
const PROFILE_PATH = '/v1/account/profile';
const BOTH = ['brokered', 'direct'] as const;
const BOB = { teamMembershipId: 'membership-bob', displayName: 'Bob Stone' };
const ACCOUNT_SOURCE: TeamCredentialSourceCandidateV1['source'] = {
    v: 1, kind: 'connected_account', credentialIncarnation: 'account-life-1',
    target: { kind: 'account', account: { service: { pluginId: 'happier.connected-account.test', localId: 'subscription' }, accountId: 'pool-account-work' } },
};
type Screen = Awaited<ReturnType<typeof renderScreen>>;

async function addHome(input?: Readonly<{ unencryptedMembers?: readonly (typeof BOB)[]; candidate?: Partial<TeamCredentialSourceCandidateV1> }>): Promise<string> {
    const serverId = await harness.addHome({ name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada',
        teamsEnabled: true, credentialResourcesEnabled: true });
    administrationTarget.controller.setMachines([{ machineId: 'machine-broker', displayName: 'Office Mac', serverId }]);
    await harness.selectHomes([serverId]);
    harness.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }) });
    harness.answer(serverId, PROFILE_PATH, { body: teamCredentialPoolProfileFixture({ id: 'account-ada' }) });
    harness.answer(serverId, '/v1/account/private-labels/recipient-census', {
        body: PrivateLabelRecipientCensusResponseV1Schema.parse({ contentEncryptionMode: 'plain', recipients: [] }) });
    answerList(serverId, []);
    harness.answer(serverId, SOURCES_PATH, { body: {
        candidates: [teamCredentialSourceCandidateFixture({ directExportSupport: 'supported', ...input?.candidate })],
        supportedKinds: ['connected_account', 'connected_pool'],
        brokerPresentation: { selectedTarget: null, eligibleTargets: [], selectedPool: null, eligiblePools: [] },
        unencryptedMembers: input?.unencryptedMembers ?? [],
    } });
    return serverId;
}

function answerList(serverId: string, resources: readonly TeamCredentialResourceSummaryV1[], manageCredentials = false): void {
    harness.answer(serverId, LIST_PATH, { body: { resources, viewer: teamCredentialViewerFixture({ offerOwnCredential: true, manageCredentials }) } });
}

/** What the writer recorded as agreed to. The Home never receives it. */
function agreed(): readonly unknown[] {
    for (const path of [CREATE_PATH, UPDATE_PATH]) for (const { input } of harness.requestsFor(path)) expect(input).not.toHaveProperty('share');
    const shares = (record.row.value as { shares: { source: unknown; unencryptedRecipients: boolean }[] } | null)?.shares ?? [];
    return shares.map(({ source, unencryptedRecipients }) => ({
        ...((source as { accountIds?: unknown }).accountIds ? { accountIds: (source as { accountIds?: unknown }).accountIds } : {}), unencryptedRecipients }));
}

async function appears(screen: Screen, testID: string): Promise<void> {
    await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON()), screen.getTextContent()).toContain(testID));
}

async function chooseSource(screen: Screen): Promise<void> {
    await appears(screen, 'team-credential-create-source');
    await vi.waitFor(() => expect(screen.findByTestId('team-credential-create-source')?.props.disabled).not.toBe(true));
    await screen.pressByTestIdAsync('team-credential-create-source');
    // The create page is mounted alone, so its picker is driven through what it published to the modal host.
    const picker = vi.mocked(Modal.show).mock.calls.at(-1)?.[0] as unknown as { props?: Record<string, unknown> };
    const step = picker?.props?.rootStep as { sections: { options: { id: string }[] }[] };
    await act(async () => { (picker?.props?.onSelect as (id: string) => void)(step.sections[0]!.options[0]!.id); });
}

beforeEach(async () => {
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetTeamActionClientForTests();
    await harness.reset();
    await harness.selectHomes([]);
    providerHarness.reset();
    administrationTarget.controller.reset();
    vi.mocked(Modal.show).mockClear();
    Modal.hideAll();
    routerPush.mockReset();
    routerReplace.mockReset();
    record.availability = { kind: 'ready' };
    record.states = {};
    record.unreadable = false;
    record.host = 'e2ee';
    record.failing = null;
    record.row = { value: null, version: 0 };
});
afterEach(standardCleanup);

describe('sharing a credential with a Team', () => {
    it('lists every account of a Pool by name and shares exactly those', async () => {
        const serverId = await addHome();
        harness.answer(serverId, PROFILE_PATH, { body: teamCredentialPoolProfileFixture({ id: 'account-ada',
            borrowed: [{ memberKey: 'borrowed-1', teamId: 'team-2', resourceId: 'resource-borrowed' }] }) });
        harness.answer(serverId, CREATE_PATH, { body: teamCredentialResourceFixture({ id: 'created' }) });
        const screen = await renderScreen(<TeamCredentialCreateScreen serverId={serverId} teamId="team-1" />);
        await chooseSource(screen);
        await appears(screen, 'team-credential-create-accounts:pool-account-spare');
        const text = screen.getTextContent();
        expect(text).toContain('Studio work');
        expect(text).toContain('Spare seat');
        expect(text).toContain('teams.credentials.share.accountOff');
        expect(text).toContain('teams.credentials.share.accountBorrowed');
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(agreed()).toEqual([
            { accountIds: ['pool-account-work', 'pool-account-spare'], unencryptedRecipients: false },
        ]));
    });

    it('offers readable copies, off, only while direct access reaches somebody without encryption', async () => {
        const serverId = await addHome({ unencryptedMembers: [BOB], candidate: { source: ACCOUNT_SOURCE, memberCount: null } });
        harness.answer(serverId, CREATE_PATH, { body: teamCredentialResourceFixture({ id: 'created' }) });
        const screen = await renderScreen(<TeamCredentialCreateScreen serverId={serverId} teamId="team-1" />);
        await chooseSource(screen);
        await appears(screen, 'team-credential-create-ceiling:direct_allowed');
        expect(screen.findByTestId('team-credential-create:readable-copies')).toBeNull();
        await screen.pressByTestIdAsync('team-credential-create-ceiling:direct_allowed');
        await appears(screen, 'team-credential-create:readable-copies');
        expect(screen.findAllByTestId('team-credential-create:readable-copies')[0]?.props.accessibilityChecked).toBe(false);
        await screen.pressByTestIdAsync('team-credential-create:readable-copies');
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(agreed()).toEqual([{ unencryptedRecipients: true }]));
    });

    it('says where to share instead of showing a form this device cannot submit', async () => {
        record.availability = { kind: 'needs_key' };
        const serverId = await addHome();
        const screen = await renderScreen(<TeamCredentialCreateScreen serverId={serverId} teamId="team-1" />);
        await appears(screen, 'team-credential-share-key-required');
        expect(screen.findByTestId('team-credential-create-source')).toBeNull();
        await screen.pressByTestIdAsync('team-credential-share-open-encryption');
        expect(routerPush).toHaveBeenCalledWith('/settings/account/security');
    });

    it('shows the current accounts after the Pool changed, and shares those', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREATE_PATH, { body: teamCredentialResourceFixture({ id: 'created' }) });
        harness.answer(serverId, PROFILE_PATH, { body: teamCredentialPoolProfileFixture({ id: 'account-ada', accounts: [],
            borrowed: [{ memberKey: 'borrowed-1', teamId: 'team-2', resourceId: 'resource-borrowed' }] }) });
        const screen = await renderScreen(<TeamCredentialCreateScreen serverId={serverId} teamId="team-1" />);
        await chooseSource(screen);
        await appears(screen, 'team-credential-create-accounts:borrowed-1');
        harness.answer(serverId, PROFILE_PATH, { body: teamCredentialPoolProfileFixture({ id: 'account-ada',
            accounts: [{ accountId: 'pool-account-work', name: 'Studio work' }, { accountId: 'pool-account-new', name: 'Night shift' }] }) });
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await appears(screen, 'team-credential-create-accounts:pool-account-new');
        expect(screen.getTextContent()).toContain('teams.credentials.share.accountsChanged');
        expect(screen.getTextContent()).not.toContain('share_pool_accounts_required');
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(agreed()).toEqual([{
            accountIds: ['pool-account-work', 'pool-account-new'], unencryptedRecipients: false }]));
    });

    it('explains unavailable label encryption and leaves the credential draft unsaved', async () => {
        const serverId = await addHome();
        const censusPath = PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH;
        harness.answer(serverId, censusPath, { status: 409, body: { error: 'encryption_unavailable' } });
        const screen = await renderScreen(<TeamCredentialCreateScreen serverId={serverId} teamId="team-1" />);
        await chooseSource(screen);
        await appears(screen, 'team-credential-create-accounts:pool-account-work');
        act(() => screen.changeTextByTestId('team-credential-create-name', 'Studio credential'));
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(harness.requestsFor(censusPath)).toHaveLength(1));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('connectedServices.errors.catalogEncryptionUnavailable'));
        expect(screen.getTextContent()).not.toContain('teams.errors.generic');
        expect(screen.findByTestId('team-credential-create-name')?.props).toMatchObject({ value: 'Studio credential', editable: true });
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        expect(routerReplace).not.toHaveBeenCalled();
    });

    it.each([
        ['share_record_unavailable', 'teams.credentials.share.notSaved', () => { record.failing = 'read'; }],
        ['share_requires_account_key', 'teams.credentials.share.keyBody', () => { record.host = 'needs_key'; }],
    ] as const)('explains %s without its code and keeps the form', async (code, label, refuse) => {
        const serverId = await addHome();
        refuse();
        const screen = await renderScreen(<TeamCredentialCreateScreen serverId={serverId} teamId="team-1" />);
        await chooseSource(screen);
        await appears(screen, 'team-credential-create-accounts:pool-account-work');
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(label));
        expect(screen.getTextContent()).not.toContain(code);
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        expect(routerReplace).not.toHaveBeenCalled();
    });

    it('opens the share the Home already holds when only the agreement is missing', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREATE_PATH, { body: teamCredentialResourceFixture({ id: 'created' }) });
        record.failing = 'write';
        const screen = await renderScreen(<TeamCredentialCreateScreen serverId={serverId} teamId="team-1" />);
        await chooseSource(screen);
        await appears(screen, 'team-credential-create-accounts:pool-account-work');
        await screen.pressByTestIdAsync('team-credential-create-submit');
        await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledTimes(1));
        const [request] = harness.requestsFor(CREATE_PATH);
        expect(String(routerReplace.mock.lastCall?.[0])).toContain((request!.input as { resourceId: string }).resourceId);
    });
});

describe('sharing an existing share again', () => {
    const own = (overrides?: Parameters<typeof teamCredentialResourceFixture>[0]) => teamCredentialResourceFixture({ displayName: 'Design Claude', ...overrides });

    /** Ada is in two Teams on this Home, so the open one is never the only candidate. */
    const TEAMS = { 'team-1': 'Platform', 'team-2': 'Night desk' };
    const recordedTeams = () => (record.row.value as { shares: { statement: { teamIds: string[] } }[] } | null)?.shares.map(({ statement }) => statement.teamIds) ?? [];

    async function openDetail(resource: TeamCredentialResourceSummaryV1, home?: Parameters<typeof addHome>[0], teamId: keyof typeof TEAMS = 'team-1') {
        const serverId = await addHome(home);
        harness.answer(serverId, '/v1/teams/get', { select: input => {
            const id = (input as { teamId: keyof typeof TEAMS }).teamId;
            return { body: teamSummaryFixture({ id, name: TEAMS[id], capabilities: teamCapabilitiesFixture({}) }) };
        } });
        harness.answer(serverId, GET_PATH, { body: resource });
        harness.answer(serverId, UPDATE_PATH, { body: { resourceId: resource.id, revision: resource.revision } });
        const screen = await renderScreen(<ModalProvider><TeamCredentialDetailScreen serverId={serverId} teamId={teamId} resourceId={resource.id} /></ModalProvider>);
        await appears(screen, 'team-credential-state');
        return { serverId, screen };
    }

    it('updates the same share with the audience shown at the press', async () => {
        record.states['resource-1'] = { kind: 'share_again', usable: false, recorded: null, newPoolAccountIds: [] };
        const resource = own({ source: ACCOUNT_SOURCE, allMembersAllowedRoutes: ['brokered'],
            groupGrants: [{ teamGroupId: 'group-one', allowedRoutes: ['brokered'] }],
            memberGrants: [{ teamMembershipId: 'membership-bob', allowedRoutes: ['brokered'] }],
        });
        const { screen } = await openDetail(resource);
        await vi.waitFor(() => expect(screen.findAllByTestId('team-credential-share-again')[0]?.props.disabled).toBe(false));
        record.states['resource-1'] = { kind: 'shared', recorded: { routes: ['brokered'], unencryptedRecipients: false } };
        await screen.pressByTestIdAsync('team-credential-share-again');
        await vi.waitFor(() => expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(1));
        expect(harness.requestsFor(UPDATE_PATH)[0]!.input).toMatchObject({
            resourceId: 'resource-1', expectedRevision: resource.revision,
            replacement: {
                custodian: { source: ACCOUNT_SOURCE, deliveryPolicy: resource.deliveryPolicy, brokerPlacement: null },
                allMembersAllowedRoutes: resource.allMembersAllowedRoutes,
                groupGrants: resource.groupGrants,
                memberGrants: resource.memberGrants,
            },
        });
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-share-again')).toBeNull());
    });

    it('shares again with the Team that is open, and names the account and that Team first', async () => {
        record.states['resource-1'] = { kind: 'share_again', usable: false, recorded: null, newPoolAccountIds: [] };
        const { screen } = await openDetail(own({ source: ACCOUNT_SOURCE, teamId: 'team-2' }), undefined, 'team-2');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.credentials.share.againWhat(account=Subscription · Studio work,team=Night desk)'));
        await vi.waitFor(() => expect(screen.findAllByTestId('team-credential-share-again')[0]?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-share-again');
        await vi.waitFor(() => expect(recordedTeams()).toEqual([['team-2']]));
        expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(1);
    });

    it('changes nothing and reads the page again when the share now belongs to another Team', async () => {
        record.states['resource-1'] = { kind: 'share_again', usable: false, recorded: null, newPoolAccountIds: [] };
        const { serverId, screen } = await openDetail(own({ source: ACCOUNT_SOURCE }));
        await vi.waitFor(() => expect(screen.findAllByTestId('team-credential-share-again')[0]?.props.disabled).toBe(false));
        harness.answer(serverId, GET_PATH, { body: own({ source: ACCOUNT_SOURCE, teamId: 'team-2' }) });
        const reads = harness.requestsFor(GET_PATH).length;
        await screen.pressByTestIdAsync('team-credential-share-again');
        // This Team no longer has the share, so the page that reads it again shows nothing of it.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('errors.permissionDenied'));
        // One read is the writer's own check; the page's is on top.
        await vi.waitFor(() => expect(harness.requestsFor(GET_PATH).length).toBeGreaterThan(reads + 1));
        expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(0);
        expect(recordedTeams()).toEqual([]);
        expect(screen.getTextContent()).not.toContain('resource_changed');
    });

    it('shares nothing while the account cannot be named', async () => {
        record.states['resource-1'] = { kind: 'share_again', usable: false, recorded: null, newPoolAccountIds: [] };
        const { screen } = await openDetail(own({ source: { ...ACCOUNT_SOURCE, target: { kind: 'account',
            account: { service: { pluginId: 'happier.connected-account.test', localId: 'subscription' }, accountId: 'not-mine' } } } as TeamCredentialSourceCandidateV1['source'] }));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.credentials.share.sourceUnnamed'));
        expect(screen.findAllByTestId('team-credential-share-again')[0]?.props.disabled).toBe(true);
        expect(screen.getTextContent()).not.toContain('not-mine');
    });

    it('names the accounts a Pool gained and confirms the whole list first', async () => {
        record.states['resource-1'] = { kind: 'share_again', usable: true, newPoolAccountIds: ['pool-account-spare'],
            recorded: { routes: ['brokered'], unencryptedRecipients: false, poolAccountIds: ['pool-account-work'] } };
        const { screen } = await openDetail(own());
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.credentials.share.againNewAccounts'));
        // As many accounts as the list names and the press shares, switched off ones too.
        expect(screen.getTextContent()).toMatch(/teams\.credentials\.share\.againWhatPool\([^)]*count=2/);
        // An account in the record can still be used, so the page names only what the Team can't use yet.
        expect(screen.getTextContent()).toContain('teams.credentials.share.againAdded');
        expect(screen.getTextContent()).not.toContain('teams.credentials.share.accountsChanged');
        expect(screen.getTextContent()).not.toContain('teams.credentials.share.againCause');
        await vi.waitFor(() => expect(screen.findAllByTestId('team-credential-share-again')[0]?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-share-again');
        expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(0);
        await appears(screen, 'team-credential-share-again-accounts:pool-account-spare');
        expect(screen.getTextContent()).toContain('Studio work');
        expect(screen.getTextContent()).toContain('teams.credentials.share.accountNew');
        await screen.pressByTestIdAsync('team-credential-share-again-confirm');
        await vi.waitFor(() => expect(agreed()).toEqual([{ accountIds: ['pool-account-work', 'pool-account-spare'], unencryptedRecipients: false }]));
    });

    it('keeps the readable copies the sharer had chosen', async () => {
        record.states['resource-1'] = { kind: 'share_again', usable: false, newPoolAccountIds: [], recorded: { routes: [...BOTH], unencryptedRecipients: true } };
        const { screen } = await openDetail(own({ source: ACCOUNT_SOURCE, deliveryPolicy: { preferredAllowedModes: [...BOTH] }, allMembersAllowedRoutes: [...BOTH] }),
            { unencryptedMembers: [BOB] });
        await vi.waitFor(() => expect(screen.findAllByTestId('team-credential-share-again')[0]?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-share-again');
        await appears(screen, 'team-credential-share-again:readable-copies');
        // The sheet asks one thing; the switch names it.
        expect(screen.getTextContent()).not.toContain('teams.credentials.share.copiesTitle');
        expect(screen.findAllByTestId('team-credential-share-again:readable-copies')[0]?.props.accessibilityChecked).toBe(true);
        await screen.pressByTestIdAsync('team-credential-share-again-confirm');
        await vi.waitFor(() => expect(agreed()).toEqual([{ unencryptedRecipients: true }]));
    });

    it('names a member without encryption who joined later and gets no copy', async () => {
        record.states['resource-1'] = { kind: 'shared', recorded: { routes: [...BOTH], unencryptedRecipients: false } };
        const shared = own({ source: ACCOUNT_SOURCE, deliveryPolicy: { preferredAllowedModes: [...BOTH] }, allMembersAllowedRoutes: [...BOTH] });
        const { screen } = await openDetail(shared, { unencryptedMembers: [BOB] });
        await vi.waitFor(() => expect(screen.findAllByTestId('team-credential-preparation').map(row => String(row.props.subtitle ?? '')).join())
            .toContain('teams.credentials.share.copiesNone'));
        expect(screen.findAllByTestId('team-credential-state').map(row => String(row.props.subtitle ?? '')).join())
            .not.toContain('teams.credentials.share.copiesNone');
        expect(screen.getTextContent()).not.toContain('teams.credentials.share.copiesBody');
        expect(screen.getTextContent()).toContain('Bob Stone');
        expect(screen.findByTestId('team-credential-share-again')).toBeNull();
    });

    it('lists what needs sharing again together, before anybody is refused', async () => {
        const again = { kind: 'share_again', usable: false, recorded: null, newPoolAccountIds: [] } as const;
        record.states = { 'resource-1': again, 'resource-3': again };
        const serverId = await addHome();
        answerList(serverId, [own({ displayName: 'Atlas' }), own({ id: 'resource-2', displayName: 'Beacon' }), own({ id: 'resource-3', displayName: 'Comet' })], true);
        const screen = await renderScreen(<TeamCredentialsScreen serverId={serverId} teamId="team-1" />);
        await appears(screen, 'team-credentials-share-again');
        const text = screen.getTextContent();
        const at = ['teams.credentials.share.againGroup', 'teams.credentials.share.againCauseMany', 'Atlas', 'Comet', 'Beacon'].map(part => text.indexOf(part));
        expect(at).not.toContain(-1);
        expect(at).toEqual([...at].sort((left, right) => left - right));
        // The group says the cause once; its rows don't repeat it.
        expect(text.split('teams.credentials.share.againCause')).toHaveLength(2);
        // Every row here is the person's own share.
        expect(text.split('teams.credentials.sharedByYou')).toHaveLength(4);
    });

    it('keeps a Pool that gained an account out of what the Team is waiting for', async () => {
        record.states = { 'resource-1': { kind: 'share_again', usable: true, newPoolAccountIds: ['pool-account-spare'],
            recorded: { routes: ['brokered'], unencryptedRecipients: false, poolAccountIds: ['pool-account-work'] } } };
        const serverId = await addHome();
        answerList(serverId, [own({ displayName: 'Atlas' })], true);
        const screen = await renderScreen(<TeamCredentialsScreen serverId={serverId} teamId="team-1" />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.credentials.share.againAdded'));
        expect(screen.findByTestId('team-credentials-share-again')).toBeNull();
    });

    it.each(['account-ada', 'account-grace'])('says a share could not be checked, and asks nobody to do anything (shared by %s)', async custodianAccountId => {
        const { screen } = await openDetail(own({ custodianAccountId, readiness: { kind: 'source_unavailable', reason: 'share_record_unavailable' },
            recoveryAction: 'source_owner_action' }));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.credentials.share.memberCheckFailed'));
        expect(screen.getTextContent()).not.toContain('teams.credentials.errors.sourceMissing');
        expect(screen.getTextContent()).not.toContain('teams.credentials.recovery.ownerHandoff');
    });

    it('says it could not check, and never asks to share again for that', async () => {
        record.unreadable = true;
        const { screen } = await openDetail(own());
        await appears(screen, 'team-credential-share-unavailable');
        expect(screen.findByTestId('team-credential-share-again')).toBeNull();
        record.unreadable = false;
        await screen.pressByTestIdAsync('team-credential-share-retry');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-share-unavailable')).toBeNull());
    });

    it('keeps a share whose ending could not be recorded, and says to try again', async () => {
        const { serverId, screen } = await openDetail(own({ source: ACCOUNT_SOURCE }));
        const { TeamCredentialShareEntryV1Schema } = await import('@happier-dev/protocol/teams/credentials/shareRecordV1');
        const { projectTeamCredentialShareSourceV1 } = await import('@happier-dev/protocol/teams/credentials/shareRecordV1');
        const { addRecipientsToShareStatementV1 } = await import('@happier-dev/protocol/teams/shareStatementV1');
        record.row = { version: 1, value: { v: 1, kind: 'team_credential_shares', shares: [TeamCredentialShareEntryV1Schema.parse({
            statement: addRecipientsToShareStatementV1(null, [{ kind: 'team', teamId: 'team-1' }]), resourceId: 'resource-1',
            source: projectTeamCredentialShareSourceV1(ACCOUNT_SOURCE), routes: ['brokered'], unencryptedRecipients: false })] } };
        record.failing = 'write';
        await screen.pressByTestIdAsync('team-credential-delete');
        await appears(screen, 'actions.confirmation-review.decision-approve');
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.credentials.share.notEnded'));
        expect(harness.requestsFor('/v1/teams/credential-resources/delete')).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain('share_record_unavailable');
        harness.answer(serverId, '/v1/teams/credential-resources/delete', { body: { resourceId: 'resource-1', revision: 4 } });
        record.failing = null;
        await screen.pressByTestIdAsync('team-credential-delete');
        await appears(screen, 'actions.confirmation-review.decision-approve');
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        await vi.waitFor(() => expect(harness.requestsFor('/v1/teams/credential-resources/delete')).toHaveLength(1));
    });

    it('tells everybody else whose turn it is', async () => {
        const { screen } = await openDetail(own({ custodianAccountId: 'account-grace', source: null, sourceOwnerDisplayName: 'Grace Hopper',
            readiness: { kind: 'source_unavailable', reason: 'share_again_required' }, recoveryAction: 'source_owner_action',
            capabilities: { updateBrokerPlacement: false, narrowDisclosure: false, refreshDirectMaterial: false } }));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.credentials.share.askAgainNamed'));
        expect(screen.getTextContent()).toContain('teams.credentials.share.againWaiting');
        expect(screen.getTextContent()).toContain('session.sharing.sharedBy(name=Grace Hopper)');
        expect(screen.findByTestId('team-credential-share-again')).toBeNull();
        // Nothing here can help until she has acted.
        expect(screen.findByTestId('team-credential-test')).toBeNull();
    });
});

describe('editing a share without the encryption key', () => {
    it('keeps the name editable and blocks what would share more', async () => {
        record.states['resource-1'] = { kind: 'needs_key' };
        const serverId = await addHome({ candidate: { offeredByResourceId: 'resource-1' } });
        harness.answer(serverId, GET_PATH, { body: teamCredentialResourceFixture({ displayName: 'Design Claude', directExportSupport: 'supported' }) });
        harness.answer(serverId, '/v1/teams/credential-resources/limits/list', { body: { limits: [], nextCursor: null } });
        const screen = await renderScreen(<TeamCredentialEditScreen serverId={serverId} teamId="team-1" resourceId="resource-1" />);
        await appears(screen, 'team-credential-edit-open-encryption');
        expect(screen.findAllByTestId('team-credential-create-source')[0]?.props.disabled).toBe(true);
        expect(screen.findAllByTestId('team-credential-edit-ceiling:direct_allowed')[0]?.props.disabled).toBe(true);
        expect(screen.findAllByTestId('team-credential-edit-name')[0]?.props.editable).toBe(true);
    });
});
