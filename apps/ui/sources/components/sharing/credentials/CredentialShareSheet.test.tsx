import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivateLabelRecipientCensusResponseV1Schema } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import type { TeamCredentialSourceCandidateV1 } from '@happier-dev/protocol/teams';

import {
    renderScreen,
    standardCleanup,
    teamCapabilitiesFixture,
    teamCredentialPoolProfileFixture,
    teamCredentialResourceFixture,
    teamCredentialSourceCandidateFixture,
    teamCredentialViewerFixture,
    teamSummaryFixture,
} from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';

import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import type { ShareSheetActions, ShareSheetAdapter, ShareSheetModel } from '@/components/sharing/shareSheetTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerPush = vi.hoisted(() => vi.fn());
/** The person's encrypted record on this device, which only its own reader opens. */
const record = vi.hoisted(() => ({ availability: 'ready' as 'ready' | 'needs_key', host: { mode: 'plain' } as unknown }));
// test-policy-boundary: the record is end-to-end encrypted Account storage; its reader needs the Account's key.
vi.mock('@/sync/ops/teams/teamCredentialShareRecord', () => ({
    readTeamCredentialShareAvailability: async () => ({ kind: record.availability }),
    readTeamCredentialShareStates: async (_scope: unknown, resources: readonly { id: string }[]) =>
        new Map(resources.map(({ id }) => [id, { kind: 'shared', recorded: null }])),
    openTeamCredentialShareRecord: async () => record.host,
}));
// The person's answer to the disclosure question; each case states its own.
const confirm = vi.hoisted(() => vi.fn(async () => true));
const alert = vi.hoisted(() => vi.fn());
const providerHarness = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(providerHarness);

installSettingsViewCommonModuleMocks({
    router: async () => ({
        useRouter: () => ({ push: routerPush, back: vi.fn(), replace: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ renderCustomModals: true, confirmResult: true, spies: { confirm, alert } }).module;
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
const { ShareSheet } = await import('@happier-dev/plugin-ui/components');
const { TeamCredentialBrokerPlacementSection } = await import('@/components/settings/teams/credentials/teamCredentialEditorDraft');
const { useCredentialShareAction } = await import('./CredentialShareSheet');

const TEAMS_LIST_PATH = '/v1/teams/list';
const LIST_PATH = '/v1/teams/credential-resources/list';
const SOURCES_PATH = '/v1/teams/credential-resources/sources/list';
const CREATE_PATH = '/v1/teams/credential-resources/create';
const UPDATE_PATH = '/v1/teams/credential-resources/update';
const DELETE_PATH = '/v1/teams/credential-resources/delete';
const TEAM = { kind: 'team', teamId: 'team-1' } as const;

function poolSource() {
    const source = teamCredentialSourceCandidateFixture().source;
    if (source.kind !== 'connected_pool') throw new Error('expected a pool fixture');
    return source;
}
const POOL_SOURCE = poolSource();

const HOME_A = { name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada' } as const;

async function addHome(home: Readonly<{ name: string; serverUrl: string; accountId: string; active?: boolean }> = HOME_A): Promise<string> {
    const serverId = await harness.addHome({ ...home, teamsEnabled: true, credentialResourcesEnabled: true });
    administrationTarget.controller.setMachines([{ machineId: 'machine-broker', displayName: 'Office Mac', serverId }]);
    await harness.selectHomes([serverId]);
    const team = teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) });
    harness.answer(serverId, TEAMS_LIST_PATH, { body: { items: [team], nextCursor: null } });
    harness.answer(serverId, '/v1/teams/get', { body: team });
    harness.answer(serverId, '/v1/account/profile', { body: teamCredentialPoolProfileFixture({ id: home.accountId }) });
    harness.answer(serverId, CREATE_PATH, { body: teamCredentialResourceFixture({ id: 'resource-created', revision: 1 }) });
    // The writer reads the share before it changes what may be used.
    harness.answer(serverId, '/v1/teams/credential-resources/get', { body: teamCredentialResourceFixture({ id: 'resource-created', custodianAccountId: home.accountId }) });
    harness.answer(serverId, '/v1/account/private-labels/recipient-census', {
        body: PrivateLabelRecipientCensusResponseV1Schema.parse({ contentEncryptionMode: 'plain', recipients: [] }),
    });
    return serverId;
}

function answerTeam(serverId: string, input: Readonly<{
    viewer: Readonly<{ offerOwnCredential: boolean; manageCredentials: boolean }>;
    candidate?: Partial<TeamCredentialSourceCandidateV1>;
    unencryptedMembers?: readonly Readonly<{ teamMembershipId: string; displayName: string | null }>[];
    /** The second computer is on by default, so where its use runs is a real choice. */
    secondComputer?: 'available' | 'offline';
}>): void {
    harness.answer(serverId, LIST_PATH, { body: { resources: [], viewer: teamCredentialViewerFixture(input.viewer) } });
    harness.answer(serverId, SOURCES_PATH, {
        body: {
            candidates: [teamCredentialSourceCandidateFixture(input.candidate)],
            supportedKinds: ['connected_pool'],
            unencryptedMembers: input.unencryptedMembers ?? [],
            brokerPresentation: {
                selectedTarget: null,
                eligibleTargets: [
                    { machineId: 'machine-broker', displayName: 'Office Mac', availability: 'available' },
                    { machineId: 'machine-second', displayName: 'Attic', availability: input.secondComputer ?? 'available' },
                ],
                selectedPool: null,
                eligiblePools: [],
            },
        },
    });
}

const MANAGER = { offerOwnCredential: true, manageCredentials: true } as const;

let openShare: (() => void) | null = null;
let sharedService: typeof POOL_SOURCE.target.service = POOL_SOURCE.target.service;
function ShareProbe(props: Readonly<{ serverId: string }>) {
    openShare = useCredentialShareAction({
        name: 'Fallbacks',
        source: { kind: 'connected_pool', serverId: props.serverId, service: sharedService, groupId: POOL_SOURCE.target.groupId },
    });
    return null;
}

/** Opens the real Share action, as the credential page's Share button does, and returns its sheet. */
async function openSheet(serverId: string) {
    const screen = await renderScreen(<ModalProvider><ShareProbe serverId={serverId} /></ModalProvider>);
    await vi.waitFor(() => expect(openShare).not.toBeNull());
    await act(async () => openShare!());
    const sheet = () => screen.findByType(ShareSheet).props as Readonly<{ model: ShareSheetModel; actions: ShareSheetActions }>;
    const row = () => sheet().model.grants.find((grant) => grant.grant.kind === 'team' && grant.grant.teamId === 'team-1');
    const addTeam = async () => {
        await vi.waitFor(() => expect(sheet().model.directory.sections
            .flatMap((section) => section.candidates)
            .some((candidate) => candidate.principal.ref.kind === 'team')).toBe(true));
        await act(async () => sheet().actions.addPrincipal(TEAM));
    };
    return { screen, sheet, row, addTeam };
}

beforeEach(async () => {
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetTeamActionClientForTests();
    await harness.reset();
    await harness.selectHomes([]);
    routerPush.mockReset();
    confirm.mockReset();
    confirm.mockImplementation(async () => true);
    alert.mockReset();
    providerHarness.reset();
    administrationTarget.controller.reset();
    record.host = { mode: 'plain' };
    openShare = null;
    sharedService = POOL_SOURCE.target.service;
});

afterEach(async () => {
    // The modal mock keeps open modals across tests: close this test's sheet before the next one opens its own.
    await act(async () => Modal.hideAll());
    standardCleanup();
});

describe('Credential Share sheet', () => {
    it('offers the credential to a Team in place: one create through the chosen machine, and no navigation', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: MANAGER, candidate: { directExportSupport: 'supported' } });
        const { screen, row, addTeam } = await openSheet(serverId);
        await addTeam();

        // Where its use runs is the one choice left; nothing is written before it.
        await vi.waitFor(() => expect(screen.findAllByType(TeamCredentialBrokerPlacementSection)).toHaveLength(1));
        expect(row()?.level).toMatchObject({ kind: 'locked', reason: { message: 'shareSheet.credentials.reasons.choosePlacement' } });
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);

        const placement = screen.findByType(TeamCredentialBrokerPlacementSection);
        await act(async () => placement.props.onChange({ kind: 'machine', machineId: 'machine-broker' }));

        await vi.waitFor(() => expect(row()?.level).toEqual({ kind: 'editable', value: 'view', options: ['view', 'edit'] }));
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1);
        expect(harness.requestsFor(CREATE_PATH)[0]!.input).toMatchObject({
            teamId: 'team-1',
            source: POOL_SOURCE,
            deliveryPolicy: { preferredAllowedModes: ['brokered'] },
            brokerPlacement: { kind: 'machine', machineId: 'machine-broker' },
            allMembersAllowedRoutes: ['brokered'],
            groupGrants: [],
            memberGrants: [],
        });
        expect(routerPush).not.toHaveBeenCalled();
    });

    it('takes the only computer that is on without asking, and shows it', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: MANAGER, secondComputer: 'offline' });
        const { screen, row, addTeam } = await openSheet(serverId);
        await addTeam();

        await vi.waitFor(() => expect(row()?.level).toMatchObject({ value: 'view' }));
        expect(harness.requestsFor(CREATE_PATH).map((request) => request.input)).toEqual([
            expect.objectContaining({ brokerPlacement: { kind: 'machine', machineId: 'machine-broker' } }),
        ]);
        expect(screen.findByType(TeamCredentialBrokerPlacementSection).props.placement)
            .toEqual({ kind: 'machine', machineId: 'machine-broker' });
    });

    it('says under “Let them use it” that members need their own login when only that Agent’s own login works', async () => {
        const useHelp = async () => {
            const { screen } = await openSheet(await addHome());
            return (screen.findByType(ShareSheet).props as { adapter: ShareSheetAdapter }).adapter.levels.view?.help;
        };
        expect(await useHelp()).toBe('shareSheet.credentials.help.use');
        await act(async () => Modal.hideAll());
        sharedService = { pluginId: 'happier.agent.devin', localId: 'devin-account' };
        expect(await useHelp()).toContain('teams.credentials.edit.brokeredNativeLoginUse');
        await act(async () => Modal.hideAll());
        // Muse asks for its own login, but CLIProxyAPI uses the same account through the machine that holds it.
        sharedService = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
        expect(await useHelp()).toBe('shareSheet.credentials.help.use');
    });

    describe('a sign-in members can only use as their own login', () => {
        const DEVIN = { pluginId: 'happier.agent.devin', localId: 'devin-account' };
        const devinSource = { ...POOL_SOURCE, target: { ...POOL_SOURCE.target, service: DEVIN } };
        const openDevin = async (viewer: Parameters<typeof answerTeam>[1]['viewer'], candidate: Partial<TeamCredentialSourceCandidateV1>,
            profile = { body: teamCredentialPoolProfileFixture({ id: HOME_A.accountId, service: DEVIN }) }) => {
            const serverId = await addHome();
            harness.answer(serverId, '/v1/account/profile', profile);
            answerTeam(serverId, { viewer, candidate: { source: devinSource, ...candidate } });
            sharedService = DEVIN;
            const sheet = await openSheet(serverId);
            await sheet.addTeam();
            return { ...sheet, serverId };
        };

        it('chooses nothing for the person: use can’t be picked, and only a confirmed value is shared', async () => {
            const { screen, sheet, row } = await openDevin(MANAGER, { directExportSupport: 'supported' });
            await vi.waitFor(() => expect(row()?.level.kind).toBe('editable'));
            const segment = (level: string) => screen.findAllByTestId(`credential-share:credential-share-level:team:team-1:${level}`)[0];
            await vi.waitFor(() => expect(segment('view')).toBeDefined());
            expect(segment('view')!.props).toMatchObject({ disabled: true, accessibilityState: { checked: false } });
            expect(segment('edit')!.props).toMatchObject({ accessibilityState: { checked: false } });
            // No machine holds a use that doesn't exist, so none is asked for.
            expect(screen.findAllByType(TeamCredentialBrokerPlacementSection)).toHaveLength(0);

            await act(async () => sheet().actions.setAccessLevel(TEAM, 'view'));
            confirm.mockImplementationOnce(async () => false);
            await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
            expect(segment('edit')!.props).toMatchObject({ accessibilityState: { checked: false } });

            await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
            await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'editable', value: 'edit' }));
            expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1);
            expect(harness.requestsFor(CREATE_PATH)[0]!.input).toMatchObject({
                source: devinSource, deliveryPolicy: { preferredAllowedModes: ['direct'] },
                allMembersAllowedRoutes: ['direct'], brokerPlacement: null,
            });
            expect(segment('view')!.props.disabled).toBe(true);
        });

        it('shares nothing when the value can’t be given either, and says why', async () => {
            const { row } = await openDevin(MANAGER, { directExportSupport: 'unsupported' });
            await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked',
                reason: { message: expect.stringContaining('teams.credentials.edit.brokeredNativeLoginUse') } }));
            expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        });

        it('asks again before Retry gives away a pool whose accounts changed', async () => {
            const stored = { value: null as string | null, version: 0 };
            const { createTeamCredentialShareStoreV1 } = await import('@happier-dev/protocol/teams/credentials/shareRecordV1');
            record.host = { mode: 'e2ee', accountId: HOME_A.accountId, store: createTeamCredentialShareStoreV1({
                read: async () => stored,
                compareAndSet: async (value, version) => { Object.assign(stored, { value, version: version + 1 }); return { success: true, version: version + 1 }; },
            }) };
            const profile = (accounts: readonly { accountId: string; name: string }[]) => ({ body: teamCredentialPoolProfileFixture({
                id: HOME_A.accountId, service: DEVIN, accounts,
                borrowed: [{ memberKey: 'borrowed-1', teamId: 'team-2', resourceId: 'resource-borrowed' }] }) });
            const { serverId, sheet, row } = await openDevin(MANAGER, { directExportSupport: 'supported' }, profile([]));
            await vi.waitFor(() => expect(row()?.level.kind).toBe('editable'));
            harness.answer(serverId, '/v1/account/profile', profile([{ accountId: 'pool-account-new', name: 'Night shift' }]));

            await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
            await vi.waitFor(() => expect(row()?.operation.kind).toBe('error'));
            expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);

            await act(async () => sheet().actions.retryMutation(TEAM));
            await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'editable', unchosen: true }));
            expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
            await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
            expect(confirm).toHaveBeenCalledTimes(2);
            await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        });

        it('writes nothing for a member who only offers it, until they choose', async () => {
            const { sheet, row } = await openDevin({ offerOwnCredential: true, manageCredentials: false }, { directExportSupport: 'supported' });
            await vi.waitFor(() => expect(row()?.level.kind).toBe('editable'));
            expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
            await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
            await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked', reason: { message: 'shareSheet.credentials.reasons.adminChooses' } }));
            expect(harness.requestsFor(CREATE_PATH)[0]!.input).toMatchObject({ deliveryPolicy: { preferredAllowedModes: ['direct'] }, allMembersAllowedRoutes: null });
        });
    });

    it('asks once before giving the value, writes nothing on Cancel, and lowers back to use without asking', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: MANAGER, candidate: { directExportSupport: 'supported' } });
        harness.answer(serverId, UPDATE_PATH, { body: { resourceId: 'resource-created', revision: 2 } });
        const { screen, sheet, row, addTeam } = await openSheet(serverId);
        await addTeam();
        await vi.waitFor(() => expect(screen.findAllByType(TeamCredentialBrokerPlacementSection)).toHaveLength(1));
        await act(async () => screen.findByType(TeamCredentialBrokerPlacementSection).props.onChange({ kind: 'machine', machineId: 'machine-broker' }));
        await vi.waitFor(() => expect(row()?.level.kind).toBe('editable'));

        confirm.mockImplementationOnce(async () => false);
        await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Platform'), expect.any(Object));
        expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(0);
        expect(row()?.level).toMatchObject({ value: 'view' });

        await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'editable', value: 'edit' }));
        expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(1);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(harness.requestsFor(UPDATE_PATH)[0]!.input).toMatchObject({
            resourceId: 'resource-created',
            expectedRevision: 1,
            replacement: {
                allMembersAllowedRoutes: ['brokered', 'direct'],
                custodian: {
                    source: POOL_SOURCE,
                    deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] },
                    brokerPlacement: { kind: 'machine', machineId: 'machine-broker' },
                },
            },
        });

        // Taking the value back discloses nothing, so the person is not asked again.
        await act(async () => sheet().actions.setAccessLevel(TEAM, 'view'));
        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'editable', value: 'view' }));
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(2);
        expect(harness.requestsFor(UPDATE_PATH)[1]!.input).toMatchObject({
            resourceId: 'resource-created',
            expectedRevision: 2,
            replacement: {
                allMembersAllowedRoutes: ['brokered'],
                custodian: { deliveryPolicy: { preferredAllowedModes: ['brokered'] } },
            },
        });
    });

    it('writes only to the Home that holds the credential, even when another Home is active', async () => {
        // Both Homes have a Team with the same id, so a write sent to the active Home would succeed there.
        const active = await addHome();
        answerTeam(active, { viewer: MANAGER, candidate: { directExportSupport: 'supported' } });
        harness.answer(active, UPDATE_PATH, { body: { resourceId: 'resource-created', revision: 2 } });
        const holder = await addHome({ name: 'Home B', serverUrl: 'https://home-b.example', accountId: 'account-bea', active: false });
        answerTeam(holder, { viewer: MANAGER, candidate: { directExportSupport: 'supported' } });
        harness.answer(holder, UPDATE_PATH, { body: { resourceId: 'resource-created', revision: 2 } });
        await harness.selectHomes([active, holder]);

        const { screen, sheet, row, addTeam } = await openSheet(holder);
        await addTeam();
        await vi.waitFor(() => expect(screen.findAllByType(TeamCredentialBrokerPlacementSection)).toHaveLength(1));
        await act(async () => screen.findByType(TeamCredentialBrokerPlacementSection).props.onChange({ kind: 'machine', machineId: 'machine-broker' }));
        await vi.waitFor(() => expect(row()?.level.kind).toBe('editable'));
        await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
        await vi.waitFor(() => expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(1));

        for (const path of [LIST_PATH, SOURCES_PATH, CREATE_PATH, UPDATE_PATH]) {
            expect(harness.requestsFor(path).length).toBeGreaterThan(0);
            expect(harness.requestsFor(path).map((request) => request.serverId)).toEqual(harness.requestsFor(path).map(() => holder));
        }
    });

    it('locks the row at use with the source owner’s reason when the value cannot be given', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: MANAGER, candidate: { directExportSupport: 'unsupported' } });
        const { screen, sheet, row, addTeam } = await openSheet(serverId);
        await addTeam();
        await vi.waitFor(() => expect(screen.findAllByType(TeamCredentialBrokerPlacementSection)).toHaveLength(1));
        await act(async () => screen.findByType(TeamCredentialBrokerPlacementSection).props.onChange({ kind: 'machine', machineId: 'machine-broker' }));

        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked', value: 'view', reason: { code: 'credential_direct_unavailable' } }));
        await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
        expect(confirm).not.toHaveBeenCalled();
        expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(0);
    });

    it('lets a member who may only offer share at once, leaving who uses it to a Team admin', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: { offerOwnCredential: true, manageCredentials: false } });
        const { screen, row, addTeam } = await openSheet(serverId);
        await addTeam();

        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked', reason: { message: 'shareSheet.credentials.reasons.adminChooses' } }));
        expect(screen.findAllByType(TeamCredentialBrokerPlacementSection)).toHaveLength(0);
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1);
        expect(harness.requestsFor(CREATE_PATH)[0]!.input).toMatchObject({
            brokerPlacement: null,
            allMembersAllowedRoutes: null,
            sessionUsePolicy: 'personal_allowed',
            groupGrants: [],
            memberGrants: [],
        });
    });

    it('says where to share when this device has no encryption key, and writes nothing', async () => {
        record.availability = 'needs_key';
        try {
            const serverId = await addHome();
            answerTeam(serverId, { viewer: MANAGER });
            const { row, addTeam } = await openSheet(serverId);
            await addTeam();
            await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked', reason: { message: 'teams.credentials.share.keyBody' } }));
            const level = row()!.level;
            if (level.kind !== 'locked') throw new Error('expected a locked row');
            await act(async () => level.reason.action?.onPress());
            expect(routerPush).toHaveBeenCalledWith('/settings/account/security');
            expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        } finally { record.availability = 'ready'; }
    });

    it('names who could only get a readable copy once the value is given, and turns it on alone', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: MANAGER, candidate: { directExportSupport: 'supported' },
            unencryptedMembers: [{ teamMembershipId: 'membership-bob', displayName: 'Bob Stone' }] });
        harness.answer(serverId, UPDATE_PATH, { body: { resourceId: 'resource-created', revision: 2 } });
        const { screen, sheet, row, addTeam } = await openSheet(serverId);
        await addTeam();
        await vi.waitFor(() => expect(screen.findAllByType(TeamCredentialBrokerPlacementSection)).toHaveLength(1));
        await act(async () => screen.findByType(TeamCredentialBrokerPlacementSection).props.onChange({ kind: 'machine', machineId: 'machine-broker' }));
        await vi.waitFor(() => expect(row()?.level.kind).toBe('editable'));
        const copies = () => screen.findAllByTestId('credential-share:team-1:readable-copies')[0];
        expect(copies()).toBeUndefined();
        await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
        await vi.waitFor(() => expect(copies()?.props.accessibilityChecked).toBe(false));
        await act(async () => copies()!.props.onPress());
        await vi.waitFor(() => expect(copies()?.props.accessibilityChecked).toBe(true));
        // The choice is the sharer's own agreement; the Home sees two updates and never the choice.
        expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(2);
        for (const { input } of harness.requestsFor(UPDATE_PATH)) expect(input).not.toHaveProperty('share');
    });

    it('says why a Team cannot take it, and writes nothing', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: { offerOwnCredential: false, manageCredentials: false } });
        const { row, addTeam } = await openSheet(serverId);
        await addTeam();

        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked', reason: { message: 'teams.credentials.create.notAllowed' } }));
        expect(harness.requestsFor(SOURCES_PATH)).toHaveLength(0);
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
    });

    it('opens the existing offer instead of offering the same credential twice', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: MANAGER, candidate: { offeredByResourceId: 'resource-existing' } });
        const { row, sheet, addTeam } = await openSheet(serverId);
        await addTeam();

        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked', reason: { message: 'shareSheet.credentials.reasons.alreadyShared' } }));
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        const level = row()!.level;
        if (level.kind !== 'locked') throw new Error('expected a locked row');
        await act(async () => sheet().actions.explain(level.reason));
        const buttons = alert.mock.calls.at(-1)?.[2] as readonly { text: string; onPress?: () => void }[] | undefined;
        await act(async () => buttons?.find((button) => button.text === 'shareSheet.credentials.reasons.openShared')?.onPress?.());
        expect(routerPush).toHaveBeenCalledWith(expect.stringContaining('/team-1/credentials/resource-existing'));
    });

    it('withdraws a written offer only after the person confirms', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: { offerOwnCredential: true, manageCredentials: false } });
        harness.answer(serverId, DELETE_PATH, { body: { resourceId: 'resource-created', revision: 2 } });
        const { row, sheet, addTeam } = await openSheet(serverId);
        await addTeam();
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        await vi.waitFor(() => expect(row()?.removal.kind).toBe('allowed'));

        await act(async () => sheet().actions.requestRemove(TEAM));
        expect(row()?.removal.kind).toBe('confirming');
        expect(harness.requestsFor(DELETE_PATH)).toHaveLength(0);
        await act(async () => sheet().actions.confirmRemove(TEAM));
        await vi.waitFor(() => expect(row()).toBeUndefined());
        expect(harness.requestsFor(DELETE_PATH)[0]!.input).toMatchObject({ resourceId: 'resource-created', expectedRevision: 1 });
    });
});
