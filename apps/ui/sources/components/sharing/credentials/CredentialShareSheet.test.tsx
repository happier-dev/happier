import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelSchemaV1';
import { PrivateLabelRecipientCensusResponseV1Schema } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { TeamCredentialResourceCreateInputV1Schema, TeamCredentialResourceGetInputV1Schema, TeamCredentialResourceSummaryV1Schema, TeamCredentialResourceUpdateInputV1Schema, type TeamCredentialResourceSummaryV1, TeamMembersListInputV1Schema, type TeamCredentialSourceCandidateV1 } from '@happier-dev/protocol/teams';
import { TEAM_CREDENTIAL_ACTION_PATHS_V1 } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { encodeBase64 } from '@/encryption/base64';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import type { TeamCredentialSourceHint } from '@/components/settings/teams/teamsRoutes';

import {
    accountDisplayProfileFixture,
    renderScreen,
    standardCleanup,
    teamCapabilitiesFixture,
    teamCredentialPoolProfileFixture,
    teamCredentialResourceFixture,
    teamCredentialSourceCandidateFixture,
    teamCredentialViewerFixture,
    teamMembershipFixture,
    teamSummaryFixture,
} from '@/dev/testkit';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';

import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import type { ShareSheetActions, ShareSheetAdapter, ShareSheetModel } from '@/components/sharing/shareSheetTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerPush = vi.hoisted(() => vi.fn());
// Let the native virtualizer render People rows without device layout measurements.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});

/** The person's encrypted record on this device, which only its own reader opens. */
const record = vi.hoisted(() => ({ availability: 'plain' as 'plain' | 'ready' | 'needs_key', host: { mode: 'plain' } as unknown }));
// test-policy-boundary: the record is end-to-end encrypted Account storage; its reader needs the Account's key.
vi.mock('@/sync/ops/teams/teamCredentialShareRecord', () => ({
    readTeamCredentialShareAvailability: async () => ({ kind: record.availability }),
    readTeamCredentialShareStates: async (_scope: unknown, resources: readonly { id: string }[]) =>
        new Map(resources.map(({ id }) => [id, record.availability === 'plain' ? { kind: 'plain' } : { kind: 'shared', recorded: null }])),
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

const providerAccount = createProviderSettingsAccountHarness();
const harness = providerAccount.home;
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

async function useEncryptedShareRecord() {
    const stored = { value: null as unknown, version: 0 };
    const { createTeamCredentialShareStoreV1 } = await import('@happier-dev/protocol/teams/credentials/shareRecordV1');
    const store = createTeamCredentialShareStoreV1({
        read: async () => ({ ...stored }),
        compareAndSet: async (value, version) => {
            if (version !== stored.version) return { success: false, ...stored };
            Object.assign(stored, { value, version: version + 1 });
            return { success: true, version: stored.version };
        },
    });
    record.availability = 'ready';
    record.host = { mode: 'e2ee', accountId: HOME_A.accountId, store };
    return store;
}

function createdCredential(input: unknown, fixtureId?: string) {
    const { resourceId, deliveryPolicy, brokerPlacement, allMembersAllowedRoutes, groupGrants, memberGrants } =
        TeamCredentialResourceCreateInputV1Schema.parse(input);
    return { body: teamCredentialResourceFixture({
        id: fixtureId ?? resourceId, revision: 1, deliveryPolicy, brokerPlacement, allMembersAllowedRoutes, groupGrants, memberGrants,
    }) };
}

async function addHome(home: Readonly<{ name: string; serverUrl: string; accountId: string; active?: boolean; serverIdentityId?: string }> = HOME_A): Promise<string> {
    const serverId = await harness.addHome({ ...home, teamsEnabled: true, credentialResourcesEnabled: true });
    administrationTarget.controller.setMachines([{ machineId: 'machine-broker', displayName: 'Office Mac', serverId }]);
    await harness.selectHomes([serverId]);
    const team = teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) });
    harness.answer(serverId, TEAMS_LIST_PATH, { body: { items: [team], nextCursor: null } });
    harness.answer(serverId, '/v1/teams/get', { body: team });
    harness.answer(serverId, '/v1/account/profile', { body: teamCredentialPoolProfileFixture({ id: home.accountId }) });
    harness.answer(serverId, CREATE_PATH, { select: input => createdCredential(input, 'resource-created') });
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
function ShareProbe(props: Readonly<{ serverId: string; source?: TeamCredentialSourceHint }>) {
    openShare = useCredentialShareAction({
        name: 'Fallbacks',
        source: props.source ?? { kind: 'connected_pool', serverId: props.serverId, service: sharedService, groupId: POOL_SOURCE.target.groupId },
    });
    return null;
}

/** Opens the real Share action, as the credential page's Share button does, and returns its sheet. */
async function openSheet(serverId: string, source?: TeamCredentialSourceHint) {
    const screen = await renderScreen(<ModalProvider><ShareProbe serverId={serverId} source={source} /></ModalProvider>);
    await vi.waitFor(() => expect(openShare).not.toBeNull());
    await act(async () => openShare!());
    const sheet = () => screen.findByType(ShareSheet).props as Readonly<{ model: ShareSheetModel; actions: ShareSheetActions }>;
    const row = () => sheet().model.grants.find((grant) => grant.grant.kind === 'team' && grant.grant.teamId === 'team-1');
    const addTeam = async (delivery?: 'view') => {
        await vi.waitFor(() => expect(sheet().model.directory.sections
            .flatMap((section) => section.candidates)
            .some((candidate) => candidate.principal.ref.kind === 'team')).toBe(true));
        await act(async () => sheet().actions.addPrincipal(TEAM));
        if (delivery) {
            await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'editable', unchosen: true }));
            await act(async () => sheet().actions.setAccessLevel(TEAM, delivery));
        }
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
    record.availability = 'plain';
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
    it.each(['name', 'duplicate', 'conflict'] as const)('maintains a friend outside any Team in an open sheet: %s', async scenario => {
        const serverId = await addHome();
        const friend = { kind: 'account', accountId: 'account-grace' } as const;
        const candidates = '/v1/user/search';
        const sourceResources = TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.sourceResources.list'];
        const listLimits = TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.limits.list'];
        let eligible = true;
        let resource: TeamCredentialResourceSummaryV1 | null = null;
        let duplicate: TeamCredentialResourceSummaryV1 | null = null;
        harness.answer(serverId, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        harness.answer(serverId, candidates, { select: (_input, request) => ({
            body: { users: eligible && new URL(request.url).searchParams.get('purpose') === 'collaboration'
                ? [{ id: friend.accountId, firstName: 'Grace', lastName: null, username: 'grace', avatar: null, bio: null, status: 'friend', publicKey: null }] : [],
                nextCursor: null },
        }) });
        answerTeam(serverId, { viewer: MANAGER, secondComputer: 'offline' });
        harness.answer(serverId, sourceResources, { select: () => ({ body: {
            resources: [resource, duplicate].flatMap(resource => resource === null ? [] : [{
                id: resource.id, team: null, accountGrants: resource.accountGrants,
                ...(scenario === 'name' ? { accountGrantProfiles: [{ accountId: friend.accountId, displayName: 'Grace' }] } : {}),
                displayName: resource.displayName, enabled: resource.enabled, revision: resource.revision,
                deliveryPolicy: resource.deliveryPolicy, brokerPlacement: resource.brokerPlacement,
                brokerPresentation: resource.brokerPresentation, readiness: resource.readiness, recoveryAction: resource.recoveryAction,
                capabilities: resource.capabilities, createdAt: resource.createdAt, updatedAt: resource.updatedAt,
            }]), nextCursor: null,
        } }) });
        harness.answer(serverId, CREATE_PATH, { select: input => {
            const created = TeamCredentialResourceCreateInputV1Schema.parse(input);
            resource = TeamCredentialResourceSummaryV1Schema.parse({
                ...teamCredentialResourceFixture(),
                id: created.resourceId, teamId: null, revision: 1, custodianAccountId: HOME_A.accountId,
                source: created.source,
                displayName: projectPrivateLabelForRecipientV1({ stored: created.displayName, recipientAccountId: HOME_A.accountId }),
                deliveryPolicy: created.deliveryPolicy,
                brokerPlacement: created.brokerPlacement, allMembersAllowedRoutes: null, accountGrants: created.accountGrants,
            });
            return { body: resource };
        } });
        const limitWindow = { recorded: '0', resetsAtUtc: '2026-01-02T00:00:00.000Z' };
        harness.answer(serverId, listLimits, { body: { limits: [
            { id: 'resource-limit', subjectKind: 'resource', subjectId: '', metric: 'inference_requests',
                period: 'day', maximum: '25', enabled: true, currentWindow: limitWindow },
            { id: 'grace-limit', subjectKind: 'team_member', subjectId: friend.accountId, metric: 'inference_requests',
                period: 'day', maximum: '5', enabled: true, currentWindow: limitWindow },
        ], nextCursor: null } });
        harness.answer(serverId, '/v1/teams/credential-resources/get', { select: input => {
            const { resourceId } = TeamCredentialResourceGetInputV1Schema.parse(input);
            return { body: [resource, duplicate].find(row => row?.id === resourceId) };
        } });
        harness.answer(serverId, DELETE_PATH, { select: input => {
            const { resourceId, expectedRevision } = input as { resourceId: string; expectedRevision: number };
            const saved = [resource, duplicate].find(row => row?.id === resourceId);
            if (!saved) throw new Error('expected a saved share');
            if (saved.revision !== expectedRevision) return { status: 409, body: { error: 'resource_changed' } };
            if (resource?.id === resourceId) resource = null;
            else duplicate = null;
            return { body: { resourceId, revision: expectedRevision + 1 } };
        } });

        const { screen, sheet } = await openSheet(serverId);
        const rows = () => sheet().model.grants.filter(({ grant }) => grant.kind === 'account' && grant.accountId === friend.accountId);
        const row = () => rows()[0];
        const press = async (id: string) => {
            await vi.waitFor(() => expect(screen.findAllByTestId(id).length, id).toBeGreaterThan(0));
            await screen.pressByTestIdAsync(id);
        };
        await act(async () => screen.changeTextByTestId('credential-share:credential-share-search', 'Grace'));
        await press('credential-share:credential-share-candidate-account:account-grace');
        await vi.waitFor(() => expect(row()?.level.kind).toBe('editable'));
        await press(`credential-share:credential-share-level:${row()!.principal.key}:view`);
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        await vi.waitFor(() => expect(row()?.operation.kind).toBe('idle'));
        expect(row()?.level).toMatchObject({ value: 'view' });
        expect(harness.requestsFor(CREATE_PATH)[0]?.input).toMatchObject({
            teamId: null, allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [],
            accountGrants: [{ accountId: friend.accountId, allowedRoutes: ['brokered'] }],
        });

        eligible = false;
        expect(resource).not.toBeNull();
        if (scenario === 'duplicate') duplicate = TeamCredentialResourceSummaryV1Schema.parse({ ...resource!, id: 'second-offer' });
        await act(async () => Modal.hideAll());
        await act(async () => openShare!());
        await vi.waitFor(() => expect(rows()).toHaveLength(scenario === 'duplicate' ? 2 : 1));
        if (scenario === 'name') expect(row()?.principal.displayName).toBe('Grace');
        const firstKey = row()!.principal.key;
        await press(`credential-share:credential-share-grant-${firstKey}`);
        await vi.waitFor(() => {
            expect(screen.findAllByTestId('credential-account-share-limit:resource-limit').length).toBeGreaterThan(0);
            expect(screen.findAllByTestId('credential-account-share-limit:grace-limit').length).toBeGreaterThan(0);
        });
        expect(harness.requestsFor(listLimits).at(-1)?.input).toMatchObject({
            resourceId: TeamCredentialResourceCreateInputV1Schema.parse(harness.requestsFor(CREATE_PATH)[0]?.input).resourceId,
        });
        const remove = async (key: string) => {
            const removeId = `credential-share:credential-share-remove:${key}`;
            if (!screen.findAllByTestId(removeId).length) await press(`credential-share:credential-share-grant-${key}`);
            await press(removeId);
            await press(`credential-share:credential-share-remove-confirm:${key}`);
        };
        if (scenario === 'conflict') {
            resource = TeamCredentialResourceSummaryV1Schema.parse({ ...resource!, revision: 5 });
            await remove(firstKey);
            await vi.waitFor(() => expect(harness.requestsFor('/v1/teams/credential-resources/get')).toHaveLength(1));
            await vi.waitFor(() => expect(row()?.removal.kind).toBe('allowed'));
            expect(harness.requestsFor(DELETE_PATH)).toHaveLength(1);
        }
        await remove(firstKey);
        if (scenario === 'duplicate') {
            await vi.waitFor(() => expect(rows()).toHaveLength(1));
            await remove(row()!.principal.key);
            expect(harness.requestsFor(DELETE_PATH).at(-1)?.input).toMatchObject({ resourceId: 'second-offer', expectedRevision: 1 });
        } else {
            expect(harness.requestsFor(DELETE_PATH).at(-1)?.input).toMatchObject({ expectedRevision: scenario === 'conflict' ? 5 : 1 });
        }
        await vi.waitFor(() => expect(rows()).toHaveLength(0));
    });

    it.each(['refused', 'lost reply'] as const)('names the friend before giving a readable copy and retries the same consent (%s)', async (firstReply) => {
        const store = await useEncryptedShareRecord();
        const credentials = { token: createAccountTokenForTests(HOME_A.accountId, { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(52), 'base64url') };
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        if (!encryption) throw new Error('Expected the Home encryption fixture to open');
        const { serverId, currentness } = await addSealingAccountHomeForTests(harness, {
            ...HOME_A, name: 'Direct share Home', serverUrl: 'https://direct-share.example',
            teamsEnabled: true, credentialResourcesEnabled: true, currentAccount: true,
            serverIdentityId: 'srv_credential_grace', credentials,
        });
        administrationTarget.controller.setMachines([{ machineId: 'machine-broker', displayName: 'Office Mac', serverId }]);
        await harness.selectHomes([serverId]);
        const accountId = 'account-copy-recipient';
        harness.answer(serverId, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        harness.answer(serverId, '/v1/user/search', { select: (_input, request) => ({
            body: { users: new URL(request.url).searchParams.get('purpose') === 'collaboration'
                ? [{ id: accountId, firstName: 'Grace', lastName: null, username: 'grace', avatar: null, bio: null, status: 'friend', publicKey: null }] : [],
                nextCursor: null },
        }) });
        const source = {
            v: 1, kind: 'connected_account', credentialIncarnation: 'personal-account-incarnation',
            target: { kind: 'account', account: { service: POOL_SOURCE.target.service, accountId: 'owner-provider-account' } },
        } as const;
        answerTeam(serverId, { viewer: MANAGER, secondComputer: 'offline', candidate: { source, directExportSupport: 'supported' } });
        harness.answer(serverId, '/v1/account/private-labels/recipient-census', { body:
            PrivateLabelRecipientCensusResponseV1Schema.parse({
                contentEncryptionMode: 'e2ee', unencryptedAccountIds: [accountId],
                recipients: [{
                    account: { kind: 'account', accountId: HOME_A.accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
                    readiness: { status: 'available', contentPublicKey: encodeBase64(encryption.contentDataKey),
                        contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey) },
                    envelopeStatus: 'missing', recipientEd25519Pk: currentness.recipientEd25519Pk, signedXWingRecipient: currentness.signedXWingRecipient,
                }],
            }),
        });
        let fail = true;
        let committed: ReturnType<typeof TeamCredentialResourceCreateInputV1Schema.parse> | null = null;
        harness.answer(serverId, CREATE_PATH, { select: input => {
            const created = TeamCredentialResourceCreateInputV1Schema.parse(input);
            if (fail) {
                if (firstReply === 'refused') return { status: 400, body: { error: 'invalid_resource_input' } };
                committed = created;
                return { dispatchThenFail: true };
            }
            if (committed && (created.resourceId !== committed.resourceId
                || JSON.stringify(created.displayName) !== JSON.stringify(committed.displayName))) {
                return { status: 409, body: { error: 'resource_changed' } };
            }
            return { body: TeamCredentialResourceSummaryV1Schema.parse({
                ...teamCredentialResourceFixture(),
                id: created.resourceId, teamId: null, revision: 1, custodianAccountId: HOME_A.accountId,
                source: created.source, displayName: projectPrivateLabelForRecipientV1({ stored: created.displayName, recipientAccountId: HOME_A.accountId }),
                deliveryPolicy: created.deliveryPolicy,
                brokerPlacement: created.brokerPlacement, allMembersAllowedRoutes: null, accountGrants: created.accountGrants,
            }) };
        } });
        const { screen, sheet } = await openSheet(serverId, { kind: 'connected_account', serverId, account: source.target.account });
        const row = () => sheet().model.grants.find(({ grant }) => grant.kind === 'account' && grant.accountId === accountId);
        const press = async (id: string) => {
            await vi.waitFor(() => expect(screen.findAllByTestId(id).length, id).toBeGreaterThan(0));
            await screen.pressByTestIdAsync(id);
        };
        await act(async () => screen.changeTextByTestId('credential-share:credential-share-search', 'Grace'));
        await press(`credential-share:credential-share-candidate-account:${accountId}`);
        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'editable', unchosen: true }));
        const key = row()!.principal.key;
        confirm.mockImplementationOnce(async () => false);
        await press(`credential-share:credential-share-level:${key}:edit`);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        expect(confirm).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining('teams.credentials.share.copiesBody'), expect.anything());
        expect(confirm).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining('Grace'), expect.anything());
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        await press(`credential-share:credential-share-level:${key}:edit`);
        await vi.waitFor(() => expect(row()?.operation.kind).toBe('error'));
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1);
        fail = false;
        await press(`credential-share:credential-share-retry:${key}`);
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(2));
        await vi.waitFor(() => expect(row()?.operation.kind).toBe('idle'));
        expect(confirm).toHaveBeenCalledTimes(2);
        expect((await store.read()).shares).toMatchObject([{ unencryptedRecipients: true,
            accountGrants: [{ accountId, allowedRoutes: ['brokered', 'direct'] }] }]);
    });

    it.each(['view', 'edit'] as const)('offers the connected credential to selected Team members without granting it to the Team (%s)', async (mode) => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: MANAGER, secondComputer: 'offline', candidate: { directExportSupport: 'supported' } });
        const members = [
            teamMembershipFixture({ id: 'membership-grace', accountId: 'account-grace', account: accountDisplayProfileFixture('Grace') }),
            teamMembershipFixture({ id: 'membership-lee', accountId: 'account-lee', account: accountDisplayProfileFixture('Lee') }),
        ];
        harness.answer(serverId, '/v1/teams/members/list', { select: input => {
            const { query } = TeamMembersListInputV1Schema.parse(input);
            return { body: { items: members.filter(member => member.account.name === query), nextCursor: null } };
        } });
        const { screen } = await openSheet(serverId);
        const press = async (id: string) => {
            await vi.waitFor(() => expect(screen.findAllByTestId(id).length, id).toBeGreaterThan(0));
            await screen.pressByTestIdAsync(id);
        };
        await act(async () => screen.changeTextByTestId('credential-share:credential-share-search', 'Team'));
        await press('credential-share:credential-share-candidate-team:team-1');
        const levelId = `credential-share:credential-share-level:team:team-1:${mode}`;
        const pickMember = async (name: string, membershipId: string) => {
            await press('credential-share-people:team-1');
            await vi.waitFor(() => expect(screen.findAllByTestId('team-credential-audience-picker:header:input').length).toBeGreaterThan(0));
            await act(async () => screen.changeTextByTestId('team-credential-audience-picker:header:input', name));
            await press(`team-credential-audience-pick-member:${membershipId}`);
        };
        // Reuse the search across sheets so a previously rendered row cannot select into a closed draft.
        await pickMember('Lee', 'membership-lee');
        await press('credential-share-remove-member:membership-lee');
        expect(screen.findAllByTestId(levelId)[0]?.props.disabled).toBe(true);
        await pickMember('Grace', 'membership-grace');
        if (mode === 'view') {
            await pickMember('Lee', 'membership-lee');
            await vi.waitFor(() => expect(screen.findAllByTestId('credential-share-remove-member:membership-lee').length).toBeGreaterThan(0));
        }
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        if (mode === 'edit') {
            confirm.mockResolvedValueOnce(false);
            await press(levelId);
            expect(confirm).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Grace'), expect.any(Object));
            expect(confirm).not.toHaveBeenCalledWith(expect.any(String), expect.stringContaining('Lee'), expect.any(Object));
            expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        }
        await press(levelId);
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        expect(harness.requestsFor(CREATE_PATH)[0]!.input).toMatchObject({
            teamId: 'team-1',
            source: POOL_SOURCE,
            allMembersAllowedRoutes: null,
            memberGrants: mode === 'view' ? [
                { teamMembershipId: 'membership-grace', allowedRoutes: ['brokered'] },
                { teamMembershipId: 'membership-lee', allowedRoutes: ['brokered'] },
            ] : [{ teamMembershipId: 'membership-grace', allowedRoutes: ['brokered', 'direct'] }],
        });
        await press('credential-share:credential-share-locked-action:team:team-1');
        expect(routerPush).toHaveBeenCalledWith(expect.stringContaining('/team-1/credentials/resource-created/edit?section=access'));
    });

    it('reopens a saved Team share on an older Home and can offer a distinct Provider slot', async () => {
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const { TeamCredentialSourceBindingV1Schema, teamCredentialSourceCandidateIdV1 } = await import('@happier-dev/protocol/teams');
        const { TEAM_CREDENTIAL_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/teams/credentials/actionsV1');
        const { createProviderConnectionsDescribeFixture, createProviderConnectionViewFixture } = await import('@/dev/testkit/harness/providerSettingsHarness');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const serverIdentityId = administrationTarget.controller.serverIdentityId;
        const serverId = await addHome({ ...HOME_A, serverIdentityId });
        const features = createRootLayoutFeaturesResponse({
            capabilities: { serverIdentity: { serverIdentityId } },
            features: { providers: { enabled: true }, teams: { enabled: true, credentialResources: { enabled: true, externalApi: { enabled: false } } } },
        });
        await providerAccount.publishFeatures(serverId, features);
        await providerAccount.publishMachines(serverId, [createMachineFixture({ id: 'machine-broker', activeAt: Date.now() })]);
        administrationTarget.controller.select('machine-broker');
        const binding = (connectionId: string) => {
            const source = TeamCredentialSourceBindingV1Schema.parse({
                v: 1, kind: 'provider_connection', connectionId,
                credentialSlotId: 'apiKey', connectionSecurityFingerprint: 'connection-security:v1:' + connectionId,
            });
            if (source.kind !== 'provider_connection') throw new Error('expected a Provider slot');
            return source;
        };
        const shared = binding('pc_held');
        const distinct = binding('pc_other');
        providerHarness.intercept(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE, async () => createProviderConnectionsDescribeFixture({
            connections: [shared, distinct].map(source => createProviderConnectionViewFixture({
                connectionId: source.connectionId,
                teamCredentialSourceOffer: {
                    connectionId: source.connectionId, credentialSlotId: source.credentialSlotId,
                    connectionSecurityFingerprint: source.connectionSecurityFingerprint, label: source.connectionId,
                },
            })),
        }));
        const resource = teamCredentialResourceFixture({
            id: 'resource-existing', custodianAccountId: HOME_A.accountId, source: shared, directExportSupport: 'supported',
            allMembersAllowedRoutes: ['brokered'], brokerPlacement: { kind: 'machine', machineId: 'machine-broker' },
        });
        answerTeam(serverId, { viewer: MANAGER });
        harness.answer(serverId, SOURCES_PATH, { body: {
            candidates: [teamCredentialSourceCandidateFixture({
                source: shared, candidateId: teamCredentialSourceCandidateIdV1(shared), label: 'Provider connection',
                memberCount: null, offeredByResourceId: resource.id, directExportSupport: 'unsupported',
            })], supportedKinds: ['provider_connection'], brokerPresentation: {
                ...resource.brokerPresentation,
                eligibleTargets: [{ machineId: 'machine-broker', displayName: 'Office Mac', availability: 'available' }],
            },
        } });
        harness.answer(serverId, '/v1/teams/credential-resources/get', { body: resource });
        const { id, displayName, enabled, revision, deliveryPolicy, brokerPlacement, brokerPresentation,
            readiness, recoveryAction, capabilities, createdAt, updatedAt } = resource;
        harness.answer(serverId, TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.sourceResources.list'], {
            select: input => {
                if (typeof input !== 'object' || input === null || 'includeAccountShares' in input) {
                    return { status: 400, body: { error: 'invalid_resource_input' } };
                }
                const request = input as { source: { connectionId?: string }; cursor?: string };
                if (request.source.connectionId !== shared.connectionId) {
                    return { body: { resources: [], nextCursor: null } };
                }
                if (request.cursor !== 'legacy-next') {
                    return { body: { resources: [], nextCursor: 'legacy-next' } };
                }
                return { body: { resources: [{
                    id, team: { id: 'team-1', name: 'Team' }, displayName, enabled, revision, deliveryPolicy,
                    brokerPlacement, brokerPresentation, readiness, recoveryAction, capabilities, createdAt, updatedAt,
                }], nextCursor: null } };
            },
        });
        function ProviderShareProbe({ source }: { source: typeof shared }) {
            openShare = useCredentialShareAction({
                name: source.connectionId,
                source: { ...source, serverId, machineId: 'machine-broker' },
            });
            return null;
        }
        const view = (source: typeof shared) => <ModalProvider><ProviderShareProbe source={source} /></ModalProvider>;
        const screen = await renderScreen(view(shared));
        const sheet = () => screen.findByType(ShareSheet).props as Readonly<{ model: ShareSheetModel; actions: ShareSheetActions }>;
        await vi.waitFor(() => expect(openShare).not.toBeNull());
        await act(async () => openShare!());
        await vi.waitFor(() => expect(providerHarness.state.requests.map(request => request.method)).toContain(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE));
        await vi.waitFor(() => expect(sheet().model.grants[0]?.level).toEqual({ kind: 'editable', value: 'view', options: ['view', 'edit'] }));
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);

        await act(async () => Modal.hideAll());
        openShare = null;
        const peerScreen = await renderScreen(view(distinct));
        const peer = () => peerScreen.findByType(ShareSheet).props as Readonly<{ model: ShareSheetModel; actions: ShareSheetActions }>;
        await vi.waitFor(() => expect(openShare).not.toBeNull());
        await act(async () => openShare!());
        await vi.waitFor(() => expect(peer().model.directory.sections.flatMap(section => section.candidates)
            .some(candidate => candidate.principal.ref.kind === 'team')).toBe(true));
        await act(async () => peer().actions.addPrincipal(TEAM));
        await vi.waitFor(() => expect(peer().model.grants[0]?.level).toMatchObject({ kind: 'editable', unchosen: true }));
        await act(async () => peer().actions.setAccessLevel(TEAM, 'view'));
        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toMatchObject([{ input: { source: distinct } }]));
    });

    it('offers the credential to a Team in place: one create through the chosen machine, and no navigation', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: MANAGER, candidate: { directExportSupport: 'supported' } });
        const { screen, sheet, row, addTeam } = await openSheet(serverId);
        await addTeam();
        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'editable', unchosen: true }));
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
        await act(async () => sheet().actions.setAccessLevel(TEAM, 'view'));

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
        await addTeam('view');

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
            const { screen, row } = await openDevin(MANAGER, { directExportSupport: 'unsupported' });
            await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked',
                reason: { message: expect.stringContaining('teams.credentials.edit.brokeredNativeLoginUse') } }));
            expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
            // The closed row says why, and never names a level the Team wasn't given.
            const level = screen.findAllByTestId('credential-share:credential-share-level:team:team-1')[0]!;
            const words = level.findAll(({ children }) => children.every(child => typeof child === 'string')).flatMap(({ children }) => children);
            expect(words).toContain('shareSheet.accessLevel');
            expect(words).not.toContain('shareSheet.credentials.levels.canUse');
            const closed = screen.findAllByTestId('credential-share:credential-share-grant-team:team-1')[0]!;
            expect(closed.props.accessibilityLabel).toContain('teams.credentials.edit.brokeredNativeLoginUse');
        });

        it('asks again before Retry gives away a pool whose accounts changed', async () => {
            await useEncryptedShareRecord();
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
        await addTeam('view');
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
        await addTeam('view');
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
        await addTeam('view');
        await vi.waitFor(() => expect(screen.findAllByType(TeamCredentialBrokerPlacementSection)).toHaveLength(1));
        await act(async () => screen.findByType(TeamCredentialBrokerPlacementSection).props.onChange({ kind: 'machine', machineId: 'machine-broker' }));

        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked', value: 'view', reason: { code: 'credential_direct_unavailable' } }));
        await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
        expect(confirm).not.toHaveBeenCalled();
        expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(0);
    });

    it('lets a member who may only offer share through the only computer, leaving who uses it to a Team admin', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: { offerOwnCredential: true, manageCredentials: false }, secondComputer: 'offline' });
        const { row, addTeam } = await openSheet(serverId);
        await addTeam();

        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked', reason: { message: 'shareSheet.credentials.reasons.adminChooses' } }));
        expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1);
        expect(harness.requestsFor(CREATE_PATH)[0]!.input).toMatchObject({
            brokerPlacement: { kind: 'machine', machineId: 'machine-broker' },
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
        } finally { record.availability = 'plain'; }
    });

    it('names who could only get a readable copy once the value is given, and turns it on alone', async () => {
        await useEncryptedShareRecord();
        const serverId = await addHome();
        answerTeam(serverId, { viewer: MANAGER, candidate: { directExportSupport: 'supported' },
            unencryptedMembers: [{ teamMembershipId: 'membership-bob', displayName: 'Bob Stone' }] });
        harness.answer(serverId, CREATE_PATH, { select: input => createdCredential(input) });
        harness.answer(serverId, '/v1/teams/credential-resources/get', { select: input => {
            const { resourceId } = TeamCredentialResourceGetInputV1Schema.parse(input);
            return { body: teamCredentialResourceFixture({ id: resourceId, custodianAccountId: HOME_A.accountId }) };
        } });
        harness.answer(serverId, UPDATE_PATH, { select: input => {
            const { resourceId, expectedRevision } = TeamCredentialResourceUpdateInputV1Schema.parse(input);
            return { body: { resourceId, revision: expectedRevision + 1 } };
        } });
        const { screen, sheet, row, addTeam } = await openSheet(serverId);
        await addTeam('view');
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
        await act(async () => copies()!.props.onPress());
        await vi.waitFor(() => expect(copies()?.props.accessibilityChecked).toBe(false));
        // The switch alone leaves everybody's access and the credential's own routes as they are.
        const [level, ...switches] = harness.requestsFor(UPDATE_PATH).map(({ input }) => input);
        expect(level).toHaveProperty('replacement');
        expect(switches).toHaveLength(2);
        for (const input of switches) {
            expect(input).not.toHaveProperty('replacement');
            expect(input).not.toHaveProperty('deliveryPolicy');
        }
    });

    it('shows direct access without a readable copies switch for a Plain Account', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: MANAGER, candidate: { directExportSupport: 'supported' },
            unencryptedMembers: [{ teamMembershipId: 'membership-bob', displayName: 'Bob Stone' }] });
        harness.answer(serverId, UPDATE_PATH, { body: { resourceId: 'resource-created', revision: 2 } });
        const { screen, sheet, row, addTeam } = await openSheet(serverId);
        await addTeam('view');
        await vi.waitFor(() => expect(screen.findAllByType(TeamCredentialBrokerPlacementSection)).toHaveLength(1));
        await act(async () => screen.findByType(TeamCredentialBrokerPlacementSection).props.onChange({ kind: 'machine', machineId: 'machine-broker' }));
        await vi.waitFor(() => expect(row()?.level.kind).toBe('editable'));
        await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
        await vi.waitFor(() => expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(1));
        expect(screen.findAllByTestId('credential-share:team-1:readable-copies')).toHaveLength(0);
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

    it('offers the ordinary Vercel Account from Share even when a Gateway choice comes first', async () => {
        const serverId = await addHome();
        const source = {
            v: 1, kind: 'connected_account', credentialIncarnation: 'vercel-account-incarnation',
            target: { kind: 'account', account: {
                service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' },
                accountId: 'vercel-team-one',
            } },
        } as const;
        answerTeam(serverId, { viewer: MANAGER, candidate: { source, directExportSupport: 'supported' } });
        const { addTeam, screen, row } = await openSheet(serverId, { kind: 'connected_account', serverId, account: source.target.account });
        await addTeam('view');
        await vi.waitFor(() => expect(screen.findAllByType(TeamCredentialBrokerPlacementSection)).toHaveLength(1));
        const placement = screen.findByType(TeamCredentialBrokerPlacementSection);
        await act(async () => placement.props.onChange({ kind: 'machine', machineId: 'machine-broker' }));

        await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(1));
        expect(harness.requestsFor(CREATE_PATH)[0]!.input).toHaveProperty('source', source);
        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'editable', options: ['view', 'edit'] }));
    });

    it.each(['ordinary', 'gateway', 'hosted'] as const)('saves the held Account binding and reopens the %s Vercel share', async purpose => {
        const serverId = await addHome();
        const accountSource = {
            v: 1, kind: 'connected_account', credentialIncarnation: 'vercel-account-incarnation',
            target: { kind: 'account', account: {
                service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' },
                accountId: 'vercel-team-one',
            } },
        } as const;
        const source = purpose !== 'gateway' ? accountSource : {
            ...accountSource,
            providerPurpose: {
                consumer: { pluginId: 'happier.provider.vercel-ai-gateway', localId: 'vercel-ai-gateway' },
                purpose: 'model-inference',
            } as const,
        };
        const routes = purpose === 'ordinary' ? ['brokered', 'direct'] as const : ['brokered'] as const;
        let resource = teamCredentialResourceFixture({
            id: 'resource-existing', custodianAccountId: HOME_A.accountId, source,
            directExportSupport: purpose === 'ordinary' ? 'supported' : 'unsupported',
            allMembersAllowedRoutes: [...routes], deliveryPolicy: { preferredAllowedModes: [...routes] },
            brokerPlacement: purpose === 'hosted' ? null : { kind: 'machine', machineId: 'machine-broker' },
        });
        answerTeam(serverId, { viewer: MANAGER, candidate: { source: accountSource, offeredByResourceId: resource.id, directExportSupport: purpose === 'hosted' ? 'unsupported' : 'supported',
            ...(purpose === 'hosted' ? { secretLocation: 'broker' as const } : {}) } });
        harness.answer(serverId, '/v1/teams/credential-resources/get', { select: () => ({ body: resource }) });
        harness.answer(serverId, TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.sourceResources.list'], {
            select: () => {
                const { id, displayName, enabled, revision, deliveryPolicy, brokerPlacement, brokerPresentation,
                    readiness, recoveryAction, capabilities, createdAt, updatedAt } = resource;
                return { body: { resources: [{
                    id, team: { id: 'team-1', name: 'Team' }, displayName, enabled, revision, deliveryPolicy,
                    brokerPlacement, brokerPresentation, readiness, recoveryAction, capabilities, createdAt, updatedAt,
                }], nextCursor: null } };
            },
        });
        harness.answer(serverId, UPDATE_PATH, { select: input => {
            const { replacement } = input as { replacement: {
                allMembersAllowedRoutes: typeof resource.allMembersAllowedRoutes;
                custodian: { source: typeof resource.source; deliveryPolicy: typeof resource.deliveryPolicy };
            } };
            resource = { ...resource, source: replacement.custodian.source, deliveryPolicy: replacement.custodian.deliveryPolicy,
                allMembersAllowedRoutes: replacement.allMembersAllowedRoutes, revision: resource.revision + 1 };
            return { body: { resourceId: resource.id, revision: resource.revision } };
        } });

        const { row, sheet, screen } = await openSheet(serverId, { kind: 'connected_account', serverId, account: accountSource.target.account });
        if (purpose === 'hosted') {
            harness.answer(serverId, '/v1/teams/members/list', { body: { items: [
                teamMembershipFixture({ id: 'membership-lee', accountId: 'account-lee', account: accountDisplayProfileFixture('Lee') }),
            ], nextCursor: null } });
            const press = async (id: string) => {
                await vi.waitFor(() => expect(screen.findAllByTestId(id).length, id).toBeGreaterThan(0));
                await screen.pressByTestIdAsync(id);
            };
            await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked', value: 'view', reason: { code: 'credential_direct_unavailable' } }));
            await press('credential-share:credential-share-level:team:team-1');
            await press('credential-share-people:team-1');
            await vi.waitFor(() => expect(screen.findAllByTestId('team-credential-audience-picker:header:input').length).toBeGreaterThan(0));
            await act(async () => screen.changeTextByTestId('team-credential-audience-picker:header:input', 'Lee'));
            await press('team-credential-audience-pick-member:membership-lee');
            // This Home has no local Broker pin. The attempt must report failure on the existing share.
            await vi.waitFor(() => expect(row()?.operation.kind).toBe('error'));
            expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(0);
            expect(harness.requestsFor(CREATE_PATH)).toHaveLength(0);
            return;
        }
        if (purpose === 'ordinary') {
            await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'editable', value: 'edit' }));
            await act(async () => sheet().actions.setAccessLevel(TEAM, 'view'));
            await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'editable', value: 'view' }));
            expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(1);
        } else {
            await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: 'locked', value: 'view', reason: { code: 'credential_direct_unavailable' } }));
            await act(async () => sheet().actions.setAccessLevel(TEAM, 'edit'));
            expect(harness.requestsFor(UPDATE_PATH)).toHaveLength(0);
        }
        expect(resource.source).toEqual(source);

        await act(async () => Modal.hideAll());
        await act(async () => openShare!());
        await vi.waitFor(() => expect(row()?.level).toMatchObject({ kind: purpose === 'ordinary' ? 'editable' : 'locked', value: 'view' }));
    });

    it.each([
        ['everyone gets the value', { allMembersAllowedRoutes: ['brokered', 'direct'] }, 'edit'],
        ['a Group gets the value', { allMembersAllowedRoutes: null, groupGrants: [{ teamGroupId: 'group-design', allowedRoutes: ['brokered', 'direct'] }] }, 'edit'],
        ['everyone uses it', { allMembersAllowedRoutes: ['brokered'] }, 'view'],
    ] as const)('tells the sharer how many people wait for the value a private service holds: %s', async (_name, audience, level) => {
        const serverId = await addHome();
        const account = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'vercel-team-one' };
        const source = { v: 1 as const, kind: 'connected_account' as const, credentialIncarnation: 'vercel-account-incarnation',
            target: { kind: 'account' as const, account } };
        const resource = teamCredentialResourceFixture({
            id: 'resource-existing', custodianAccountId: HOME_A.accountId, source, directExportSupport: 'supported',
            allMembersAllowedRoutes: audience.allMembersAllowedRoutes ? [...audience.allMembersAllowedRoutes] : null,
            groupGrants: 'groupGrants' in audience ? audience.groupGrants.map(grant => ({ ...grant, allowedRoutes: [...grant.allowedRoutes] })) : [],
            deliveryPolicy: { preferredAllowedModes: level === 'edit' ? ['brokered', 'direct'] : ['brokered'] },
        });
        answerTeam(serverId, { viewer: MANAGER, candidate: { source, offeredByResourceId: resource.id, directExportSupport: 'supported', secretLocation: 'broker' } });
        harness.answer(serverId, '/v1/teams/credential-resources/get', { body: resource });
        const { id, displayName, enabled, revision, deliveryPolicy, brokerPlacement, brokerPresentation,
            readiness, recoveryAction, capabilities, createdAt, updatedAt } = resource;
        harness.answer(serverId, TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.sourceResources.list'], { body: { resources: [{
            id, team: { id: 'team-1', name: 'Team' }, displayName, enabled, revision, deliveryPolicy,
            brokerPlacement, brokerPresentation, readiness, recoveryAction, capabilities, createdAt, updatedAt,
        }], nextCursor: null } });
        const WAITING_PATH = `/v2/teams/team-1/credential-resources/${id}/direct-material`;
        let pending = 3;
        harness.answer(serverId, WAITING_PATH, { select: () => ({ body: pending > 0
            ? { status: 'not_ready', reason: 'preparation_pending', counts: { pending } }
            : { status: 'ready', reason: null, counts: { pending } } }) });
        harness.answer(serverId, '/v1/teams/members/list', { body: { items: [
            teamMembershipFixture({ id: 'membership-lee', accountId: 'account-lee', account: accountDisplayProfileFixture('Lee') }),
        ], nextCursor: null } });

        const { row, screen } = await openSheet(serverId, { kind: 'connected_account', serverId, account });
        await vi.waitFor(() => expect(row()?.level).toMatchObject({ value: level }));
        const waiting = (count: number) => `teams.credentials.share.valueWaiting(count=${count})`;
        if (level === 'view') {
            expect(screen.getTextContent()).not.toContain('valueWaiting');
            expect(harness.requestsFor(WAITING_PATH)).toHaveLength(0);
            return;
        }
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(waiting(3)));

        // Somebody else shared meanwhile. The row reads the Home again once this press is over.
        pending = 2;
        const press = async (testId: string) => {
            await vi.waitFor(() => expect(screen.findAllByTestId(testId).length, testId).toBeGreaterThan(0));
            await screen.pressByTestIdAsync(testId);
        };
        const shareWithLee = async () => {
            await press('credential-share-people:team-1');
            await vi.waitFor(() => expect(screen.findAllByTestId('team-credential-audience-picker:header:input').length).toBeGreaterThan(0));
            await act(async () => screen.changeTextByTestId('team-credential-audience-picker:header:input', 'Lee'));
            await press('team-credential-audience-pick-member:membership-lee');
        };
        await press('credential-share:credential-share-level:team:team-1');
        await shareWithLee();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(waiting(2)));
        expect(screen.getTextContent()).not.toContain(waiting(3));
        pending = 0;
        await shareWithLee();
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('valueWaiting'));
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

    it('lends a removed connection again under the id its apps already name', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: { offerOwnCredential: true, manageCredentials: false } });
        harness.answer(serverId, DELETE_PATH, { body: { resourceId: 'resource-created', revision: 2 } });
        const { row, sheet, addTeam } = await openSheet(serverId);
        for (const lent of [1, 2]) {
            await addTeam();
            await vi.waitFor(() => expect(harness.requestsFor(CREATE_PATH)).toHaveLength(lent));
            await vi.waitFor(() => expect(row()?.removal.kind).toBe('allowed'));
            if (lent === 2) break;
            await act(async () => sheet().actions.requestRemove(TEAM));
            await act(async () => sheet().actions.confirmRemove(TEAM));
            await vi.waitFor(() => expect(row()).toBeUndefined());
        }
        const [first, again] = harness.requestsFor(CREATE_PATH).map(({ input }) => TeamCredentialResourceCreateInputV1Schema.parse(input));
        expect(again!.resourceId).toBe(first!.resourceId);
    });

    it('gives Retry a new id when the Home keeps the earlier one', async () => {
        const serverId = await addHome();
        answerTeam(serverId, { viewer: { offerOwnCredential: true, manageCredentials: false } });
        harness.answer(serverId, CREATE_PATH, { status: 404, body: { error: 'not_found_or_not_visible' } });
        const { row, sheet, addTeam } = await openSheet(serverId);
        await addTeam();
        await vi.waitFor(() => expect(row()?.operation.kind).toBe('error'));
        harness.answer(serverId, CREATE_PATH, { select: input => createdCredential(input, 'resource-created') });
        await act(async () => sheet().actions.retryMutation(TEAM));
        await vi.waitFor(() => expect(row()?.removal.kind).toBe('allowed'));
        const [first, again] = harness.requestsFor(CREATE_PATH).map(({ input }) => TeamCredentialResourceCreateInputV1Schema.parse(input));
        expect(again!.resourceId).not.toBe(first!.resourceId);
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
