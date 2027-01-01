import * as React from 'react';
import { t } from '@/text';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    machinePoolActionEndpointPathV1} from '@happier-dev/protocol/machines/pools/actionsV1';
import {
    MachinePoolListOutputV1Schema,
    MachinePoolPrivateLabelProjectionV1Schema,
    type MachinePoolViewV1,
} from '@happier-dev/protocol/machines/pools/v1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceUpdateInputV1Schema, TeamCredentialUsageLimitListInputV1Schema, TeamMemberGetInputV1Schema, type TeamCredentialUsageLimitV1 } from '@happier-dev/protocol/teams';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PrivateLabelStoredV1Schema, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, PrivateLabelRecipientCensusResponseV1Schema } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';

import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { accountDisplayProfileFixture, collectRenderedTestIds, createDeferred, renderScreen, standardCleanup, teamCapabilitiesFixture, teamCredentialPoolProfileFixture, teamCredentialResourceFixture, teamCredentialSourceCandidateFixture, teamCredentialViewerFixture, teamGroupFixture, teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { teamCredentialDisplayNameBinding } from '@/sync/ops/teams/teamCredentialLabels';
import { projectTeamCredentialShareSourceV1, TEAM_CREDENTIAL_SHARES_KV_KEY_V1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import {
    applyTeamCredentialResource,
    applyTeamCredentialResourcesPage,
    applyTeamProjection,
} from '@/sync/store/teams/teamsSnapshots';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerBack = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());
const history = vi.hoisted(() => ({ canGoBack: true }));
const routerPush = vi.hoisted(() => vi.fn());
const modalConfirm = vi.hoisted(() => vi.fn<import('@/modal').IModal['confirm']>(async () => true));
installSettingsViewCommonModuleMocks({
    router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        router: { back: routerBack, push: routerPush, replace: routerReplace, canGoBack: () => history.canGoBack },
    }).module,
    storage: 'real',
    text: async () => vi.importActual<typeof import('@/text')>('@/text'),
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
        spies: {
            confirm: modalConfirm,
        },
    }).module,
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { createMachineAdministrationTargetSelectionMock, installMachineAdministrationTargetSelectionBoundary } = await import('@/dev/testkit/mocks/machineAdministrationTargetSelection');
const administrationTarget = createMachineAdministrationTargetSelectionMock({ selectedMachineId: null });
installMachineAdministrationTargetSelectionBoundary(administrationTarget);
// Cold-load the real owner graph after transport installation, before case deadlines.
const { storage } = await import('@/sync/domains/state/storage');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { openTeamCredentialShareRecord } = await import('@/sync/ops/teams/teamCredentialShareRecord');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { resetMachinePoolSyncRuntimeForTests } = await import('@/sync/engine/machines/machinePoolSyncRuntime');
const { resetMachinePoolProjectionForTests } = await import('@/sync/engine/machines/machinePoolProjection');

const TEAM_GET_PATH = '/v1/teams/get';
const CREDENTIALS_LIST_PATH = '/v1/teams/credential-resources/list';
const CREDENTIAL_GET_PATH = '/v1/teams/credential-resources/get';
const CREDENTIAL_UPDATE_PATH = '/v1/teams/credential-resources/update';
const REQUEST_POLICY_SUPPORT_PATH = '/v1/teams/credential-resources/request-policy-support/get';
const LIMITS_LIST_PATH = '/v1/teams/credential-resources/limits/list';
const ARTIFACT_CREATE_PATH = '/v1/artifacts';
const developmentPoolName = MachinePoolPrivateLabelProjectionV1Schema.parse({
    kind: 'available', label: { content: { t: 'plain', v: 'Development' }, recipientEnvelope: null },
});

function poolView(id: string, name: string, connectedCount: number): MachinePoolViewV1 {
    return {
        pool: {
            id,
            name,
            description: null,
            revision: 1,
            createdAt: 1,
            updatedAt: 1,
            members: [{ machineId: 'machine-a', priorityTier: 0, enabled: true, state: 'connected' }],
        },
        availability: { state: 'known', connectedCount, enabledCount: 1 },
    };
}

const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const hostedAccountCredentials = { token: createAccountTokenForTests('account-ada', { currentAccount: true }),
    secret: encodeBase64(new Uint8Array(32).fill(5), 'base64url') };
const encryptedAccountCredentials = {
    token: createAccountTokenForTests('account-ada'), secret: encodeBase64(new Uint8Array(32).fill(5), 'base64url'),
};

function lastCredentialUpdateInput() {
    return TeamCredentialResourceUpdateInputV1Schema.parse(harness.requestsFor(CREDENTIAL_UPDATE_PATH).at(-1)?.input);
}

function findDeclaredRow(
    screen: Readonly<{ findAllByTestId: (testID: string) => readonly ReactTestInstance[] }>,
    testID: string,
) {
    return screen.findAllByTestId(testID)[0] ?? null;
}

function brokerMachineSelector(screen: Readonly<{ findByType: (type: string) => ReactTestInstance }>) {
    return screen.findByType('MachineAdministrationTargetSelector');
}

function selectBrokerMachine(
    screen: Readonly<{ findByType: (type: string) => ReactTestInstance }>,
    machineId: string,
): void {
    const selection = brokerMachineSelector(screen).props.selection;
    const row = selection.pickerRows.find((candidateRow: { candidate: { target: { machineId: string } } }) => (
        candidateRow.candidate.target.machineId === machineId
    ));
    if (!row) throw new Error(`missing broker Machine ${machineId}`);
    act(() => selection.selectTarget(row.candidate.target));
}

const BROKER_ROW_PREFIX = 'team-credential-edit-broker:';

/**
 * The broker-location choices are one radio group, so their semantics are read
 * from the rendered tree rather than from declared props: a row that merely
 * looks selected while publishing a button role is the defect these assert.
 * Arrow-key roving inside that group belongs to its owner and is proven at
 * `components/ui/lists/ItemGroup.radioGroup.test.tsx`, which runs the web
 * runtime this screen harness does not.
 */
type BrokerSemanticsScreen = Readonly<{
    root: ReactTestInstance;
}>;

function hostNodes(scope: ReactTestInstance, predicate: (node: ReactTestInstance) => boolean) {
    return scope.findAll((node) => typeof node.type === 'string' && predicate(node));
}

/** The role this node publishes, whichever platform channel carries it. */
function publishedRole(node: ReactTestInstance): unknown {
    return node.props?.role ?? node.props?.accessibilityRole;
}

function publishedChecked(node: ReactTestInstance): unknown {
    return node.props?.['aria-checked'] ?? node.props?.accessibilityState?.checked;
}

/** Every rendered group that actually contains a broker-location row. */
function brokerLocationRadioGroups(screen: BrokerSemanticsScreen) {
    return hostNodes(screen.root, (node) => publishedRole(node) === 'radiogroup')
        .filter((group) => hostNodes(group, (row) => (
            typeof row.props?.testID === 'string' && row.props.testID.startsWith(BROKER_ROW_PREFIX)
        )).length > 0);
}

function brokerLocationRadioGroup(screen: BrokerSemanticsScreen) {
    const groups = brokerLocationRadioGroups(screen);
    expect(groups).toHaveLength(1);
    return groups[0]!;
}

/** The accessible radio choices of the one broker-location group, in render order. */
function brokerChoiceRadios(screen: BrokerSemanticsScreen) {
    return hostNodes(brokerLocationRadioGroup(screen), (node) => publishedRole(node) === 'radio');
}

function brokerChoiceTestIds(screen: BrokerSemanticsScreen): string[] {
    return brokerChoiceRadios(screen).map((row) => String(row.props.testID));
}

function checkedBrokerChoiceTestIds(screen: BrokerSemanticsScreen): string[] {
    return brokerChoiceRadios(screen)
        .filter((row) => publishedChecked(row) === true)
        .map((row) => String(row.props.testID));
}

async function renderEditor(params?: Readonly<{
    approvalRequired?: boolean;
    poolsEnabled?: boolean;
    sourceOwner?: boolean;
    placement?: 'machine' | 'pool' | 'none';
    /** The focused administration routes render exactly one section. */
    section?: 'access' | 'request_policy' | 'limits';
    roster?: readonly ReturnType<typeof teamMembershipFixture>[];
    groups?: readonly ReturnType<typeof teamGroupFixture>[];
    beforeMount?: (serverId: string) => void;
    sourceReadFails?: boolean;
    hostedBroker?: boolean;
    unencryptedMembers?: readonly { teamMembershipId: string; displayName: string }[];
    limitsRefusal?: Readonly<{ status: number; error: string }>;
    usageLimits?: readonly TeamCredentialUsageLimitV1[];
    requestPolicySupportUnavailable?: boolean;
    resourceOverrides?: Parameters<typeof teamCredentialResourceFixture>[0];
    /** The older row this device still holds from the list, from before a save. */
    heldFromList?: Parameters<typeof teamCredentialResourceFixture>[0];
    /** The person's Account keeps its content end-to-end encrypted on this device. */
    encryptedAccount?: boolean;
    missingShareRecord?: boolean;
    /** Holds the answer this device needs before it can open an encrypted name. */
    nameStillOpening?: Promise<unknown>;
    automationScopeBoundary?: Readonly<{ current: () => boolean; allow: () => void }>;
}>) {
    const serverId = await harness.addHome({
        name: 'Home A',
        ...(params?.hostedBroker ? { serverIdentityId: 'srv_hosted_team_edit' } : {}),
        serverUrl: 'https://team-credential-placement.test',
        accountId: 'account-ada',
        teamsEnabled: true,
        credentialResourcesEnabled: true,
        machinePoolsEnabled: params?.poolsEnabled !== false,
        ...(params?.encryptedAccount ? {
            accountEncryptionMode: 'e2ee' as const,
            credentials: params.hostedBroker ? hostedAccountCredentials : encryptedAccountCredentials,
        } : {}),
    });
    await harness.selectHomes([serverId]);
    if (params?.nameStillOpening) {
        const opening = params.nameStillOpening;
        harness.answer(serverId, '/v1/account/encryption', { select: async () => { await opening; return undefined; }, body: { mode: 'e2ee', updatedAt: 0 } });
    }
    const accountProfile = teamCredentialPoolProfileFixture({ id: 'account-ada' });
    harness.answer(serverId, '/v1/account/profile', { body: accountProfile });
    harness.answer(serverId, '/v1/account/private-labels/recipient-census', {
        body: PrivateLabelRecipientCensusResponseV1Schema.parse({ contentEncryptionMode: 'plain', recipients: [] }),
    });
    administrationTarget.controller.setMachines([
        { machineId: 'machine-exact', displayName: 'Ada’s Mac mini', serverId, serverIdentityId: 'identity-home-a', serverLabel: 'Home A' },
        { machineId: 'machine-offline', displayName: 'Travel laptop', availability: 'offline', serverId, serverIdentityId: 'identity-home-a', serverLabel: 'Home A' },
        { machineId: 'machine-update', displayName: 'Old broker', serverId, serverIdentityId: 'identity-home-a', serverLabel: 'Home A' },
        { machineId: 'machine-ineligible', displayName: 'Private laptop', serverId, serverIdentityId: 'identity-home-a', serverLabel: 'Home A' },
        { machineId: 'machine-exact', displayName: 'Other Home Machine', serverId: 'other-home', serverIdentityId: 'identity-home-b', serverLabel: 'Home B' },
    ]);
    const team = teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) });
    harness.answer(serverId, TEAM_GET_PATH, { body: team });
    if (params?.roster) harness.answer(serverId, '/v1/teams/members/list', {
        body: { items: params.roster, nextCursor: null },
    });
    if (params?.groups) harness.answer(serverId, '/v1/teams/groups/list', {
        body: { items: params.groups, nextCursor: null },
    });
    const firstPoolId = '00000000-0000-4000-8000-000000000001';
    const secondPoolId = '00000000-0000-4000-8000-000000000002';
    const pools = [
        poolView(firstPoolId, 'Development', 1),
        poolView(secondPoolId, 'Development', 1),
    ];
    const resource = teamCredentialResourceFixture({
        ...(params?.sourceOwner === false ? { source: null } : {}),
        brokerPlacement: params?.placement === 'none'
            ? null
            : params?.placement === 'pool'
                ? { kind: 'machine_pool', poolId: firstPoolId }
                : { kind: 'machine', machineId: 'machine-exact' },
        brokerPresentation: {
            selectedTarget: {
                machineId: 'machine-exact', displayName: 'Ada’s Mac mini', availability: 'available',
            },
            eligibleTargets: [
                { machineId: 'machine-exact', displayName: 'Ada’s Mac mini', availability: 'available' },
                { machineId: 'machine-offline', displayName: 'Travel laptop', availability: 'offline' },
                { machineId: 'machine-update', displayName: 'Old broker', availability: 'update_required' },
            ],
            selectedPool: params?.placement === 'pool' ? {
                poolId: firstPoolId,
                displayName: developmentPoolName,
                availability: 'unavailable',
                availableMachineCount: 0,
            } : null,
            eligiblePools: [{
                poolId: firstPoolId,
                displayName: developmentPoolName,
                availability: 'unavailable',
                availableMachineCount: 0,
            }, {
                poolId: secondPoolId,
                displayName: developmentPoolName,
                availability: 'not_verified',
                availableMachineCount: null,
            }],
        },
        ...params?.resourceOverrides,
    });
    harness.answer(serverId, CREDENTIALS_LIST_PATH, {
        body: {
            resources: [resource],
            viewer: teamCredentialViewerFixture({ manageCredentials: true }),
        },
    });
    if (params?.automationScopeBoundary) {
        const boundary = params.automationScopeBoundary;
        const { TEAM_CREDENTIAL_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/teams/credentials/actionsV1');
        harness.answer(serverId, CREDENTIAL_GET_PATH, { select: input => ({
            body: (input as { includeAutomationScopes?: boolean } | null)?.includeAutomationScopes
                ? { ...resource, automationScopes: [{ grant: { kind: 'team' }, allowed: boundary.current() }] } : resource,
        }) });
        harness.answer(serverId, TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.audience.set'], { select: () => {
            boundary.allow();
            return { body: { resourceId: resource.id, revision: resource.revision } };
        } });
        await harness.setActionPolicy(serverId, 'teams.credentials.audience.set', 'ui', 'allowed');
    } else harness.answer(serverId, CREDENTIAL_GET_PATH, { body: resource });
    harness.answer(serverId, CREDENTIAL_UPDATE_PATH, { body: { resourceId: resource.id, revision: resource.revision + 1 } });
    if (params?.requestPolicySupportUnavailable) {
        harness.answer(serverId, REQUEST_POLICY_SUPPORT_PATH, {
            body: { status: 'unavailable', reason: 'source_unavailable' },
        });
    }
    harness.answer(serverId, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, { body: TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources: [], nextCursor: null, failures: [] }) });
    let savedLimits = params?.usageLimits ?? [];
    harness.answer(serverId, LIMITS_LIST_PATH, params?.limitsRefusal
        ? { status: params.limitsRefusal.status, body: { error: params.limitsRefusal.error } }
        : { select: input => {
            const { cursor, limit } = TeamCredentialUsageLimitListInputV1Schema.parse(input);
            const start = cursor === undefined ? 0 : savedLimits.findIndex(row => row.id === cursor) + 1;
            const limits = savedLimits.slice(start, start + limit);
            return { body: { limits, nextCursor: start + limit < savedLimits.length ? limits.at(-1)!.id : null } };
        } });
    if (params?.usageLimits) {
        harness.answer(serverId, CREDENTIAL_UPDATE_PATH, { select: input => {
            const delta = TeamCredentialResourceUpdateInputV1Schema.parse(input).replacement?.usageLimitDelta;
            const upserts = delta?.upserts ?? [];
            savedLimits = savedLimits.filter(row => !delta?.deleteIds.includes(row.id)).map(row => {
                const update = upserts.find(limit => limit.id === row.id);
                return update ? { ...row, ...update } : row;
            });
            return { body: { resourceId: resource.id, revision: resource.revision } };
        } });
    }
    if (params?.unencryptedMembers && resource.source) {
        harness.answer(serverId, '/v1/teams/credential-resources/sources/list', { body: {
            candidates: [teamCredentialSourceCandidateFixture({ source: resource.source, directExportSupport: 'supported' })],
            supportedKinds: ['connected_account', 'connected_pool'],
            brokerPresentation: resource.brokerPresentation,
            unencryptedMembers: params.unencryptedMembers,
        } });
    }
    if (params?.sourceReadFails) {
        harness.answer(serverId, '/v1/teams/credential-resources/sources/list', { status: 503 });
    }
    storage.setState({
        machineListByServerId: { [serverId]: [] },
        machineListStatusByServerId: { [serverId]: 'idle' },
        machinePoolListByServerId: { [serverId]: pools },
        machinePoolListStatusByServerId: { [serverId]: 'idle' },
        machinePoolAccountIdByServerId: { [serverId]: 'account-ada' },
    });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-ada' };
    const address = { serverId, teamId: 'team-1' };
    applyTeamProjection({ scope, address, team, observedAt: 1 });
    applyTeamCredentialResourcesPage({
        scope,
        address,
        resources: [params?.heldFromList ? { ...resource, ...teamCredentialResourceFixture({ ...params.resourceOverrides, ...params.heldFromList }) } : resource],
        viewer: teamCredentialViewerFixture({ manageCredentials: true }),
        observedAt: 1,
    });
    if (params?.encryptedAccount && (params.unencryptedMembers || params.hostedBroker) && resource.source) {
        harness.answer(serverId, '/v1/account/encryption/currentness', {
            body: createAccountEncryptionCurrentnessFixtureForCredentials(encryptedAccountCredentials),
        });
        const kv = createAccountKvHttpFixture();
        const answerKv = { select: async (_input: unknown, { url, init }: { url: string; init?: RequestInit }) => {
            const response = await kv.handleFetch(url, init);
            if (!response) throw new Error('Expected a KV request');
            return { status: response.status, body: await response.json() };
        } };
        harness.answer(serverId, `/v1/kv/${TEAM_CREDENTIAL_SHARES_KV_KEY_V1}`, answerKv);
        harness.answer(serverId, '/v1/kv', answerKv);
        harness.answer(serverId, '/v1/kv/bulk', answerKv);

        if (!params.missingShareRecord) {
            const account = await captureLazyActionAccountContext(serverId, undefined, undefined, scope);
            try {
                const host = await openTeamCredentialShareRecord(account);
                const shareSource = projectTeamCredentialShareSourceV1(
                    resource.source, accountProfile.connectedAccountsV4?.map(({ ref }) => ref.accountId),
                );
                if (host.mode !== 'e2ee' || !shareSource) throw new Error('Expected a record for an encrypted share');
                await host.store.put({
                    resourceId: resource.id, statement: { v: 1, teamIds: [resource.teamId] },
                    source: shareSource, routes: resource.deliveryPolicy.preferredAllowedModes, unencryptedRecipients: false,
                });
            } finally {
                account.dispose();
            }
        }
    }
    if (params?.approvalRequired === true) {
        await harness.requireUiApproval(serverId, 'teams.credentials.update');
    }
    const { TeamCredentialEditScreen } = await import('./TeamCredentialEditScreen');
    params?.beforeMount?.(serverId);
    const mount = () => renderScreen(
        <TeamCredentialEditScreen
            serverId={serverId}
            teamId="team-1"
            resourceId="resource-1"
            {...(params?.section ? { section: params.section } : {})}
        />,
    );
    const screen = await mount();
    if (params?.limitsRefusal || params?.nameStillOpening) return { screen, firstPoolId, secondPoolId, resource, serverId, mount };
    await waitForHomeGovernance(() => expect(collectRenderedTestIds(screen.tree.toJSON()), JSON.stringify({
        text: screen.getTextContent(), requests: harness.requests.map(request => request.path),
    }))
        .toContain('team-credential-edit-save'));
    if (params?.sourceOwner !== false && params?.poolsEnabled !== false && !params?.section
        && resource.brokerPresentation.eligiblePools.length > 0) {
        await vi.waitFor(() => {
            for (const pool of resource.brokerPresentation.eligiblePools) {
                expect(findDeclaredRow(screen,
                    `team-credential-edit-broker:machine_pool:${pool.poolId}`)).not.toBeNull();
            }
        });
    }
    return { screen, firstPoolId, secondPoolId, resource, serverId, mount };
}

it.each(['Bob', 'everyone', 'Share Again for Bob and Lee', 'Share Again failure'] as const)('handles the hosted Team press for %s', async audience => {
    const namedRecovery = audience === 'Share Again for Bob and Lee';
    const brokerFailure = audience === 'Share Again failure';
    const shareAgain = namedRecovery || brokerFailure;
    const { deriveAccountMlDsa65PublicKey } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
    const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { BrokerPersonPermissionBatchV1Schema, computeBrokerPermissionDigestV1, HOME_BROKER_PERMISSIONS_PATH_V1 } =
        await import('@happier-dev/protocol/broker/brokerPermissionV1');
    const { teamCredentialDirectMaterialPathV1 } = await import('@happier-dev/protocol/teams/credentials/directMaterialV1');
    const { prepareInstalledBrokerOAuthEntry } = await import('@/sync/ops/actions/actionAccountAutomationArming');
    const { createUiConnectedAccountCredentialPersistence } = await import('@/sync/ops/connectedAccounts/connectedAccountCredentialPersistence');
    const { QualifiedConnectedAccountCredentialMutationV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
    const appConfig = await import('@/sync/runtime/appConfig');
    const accountId = 'account-ada';
    const teamId = 'team-1';
    const resourceId = 'resource-1';
    const ref = { service: { pluginId: 'happier.connected-account.test', localId: 'subscription' }, accountId: 'pool-account-work' };
    const source = { v: 1, kind: 'connected_account', credentialIncarnation: 'hosted-account',
        target: { kind: 'account', account: ref } } as const;
    const sourceVersion = 'csr_123456789ABCDEFGHJKMNPQRST';
    const materialPath = teamCredentialDirectMaterialPathV1({ teamId, resourceId });
    const wrapping = await createXWingDraft11Recipient(new Uint8Array(32).fill(42));
    const wrappingKey = { keyId: 'test-wrapping-key', publicKey: encodeBase64(wrapping.publicKey, 'base64url') };
    const pin = { v: 1, homeId: 'srv_hosted_team_edit', brokerId: 'installed-broker',
        homeOrigin: 'https://team-credential-placement.test', wrappingKey, proofLifetimeMs: 55_000,
        callbackUrl: 'https://broker.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/connected-account/callback' } as const;
    const config = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: pin });
    try {
        const roster = [
            teamMembershipFixture({ id: 'membership-bob', accountId: 'account-bob', account: accountDisplayProfileFixture('Bob') }),
            teamMembershipFixture({ id: 'membership-lee', accountId: 'account-lee', account: accountDisplayProfileFixture('Lee') }),
        ];
        const { screen, serverId } = await renderEditor({
            ...(shareAgain ? { missingShareRecord: true, poolsEnabled: false } : { section: 'access' as const }),
            hostedBroker: true, encryptedAccount: true, placement: 'none',
            roster,
            groups: [],
            resourceOverrides: { source, directExportSupport: 'unsupported',
                ...(brokerFailure ? { allMembersAllowedRoutes: ['brokered'] } : {}), memberGrants: [
                ...(namedRecovery ? [{ teamMembershipId: 'membership-bob', allowedRoutes: ['brokered' as const] }] : []),
                { teamMembershipId: 'membership-lee', allowedRoutes: ['brokered'] },
            ] },
            beforeMount: id => harness.answer(id, '/v1/teams/credential-resources/sources/list', { body: {
                candidates: [teamCredentialSourceCandidateFixture({ source, directExportSupport: 'unsupported', secretLocation: 'broker' })],
                supportedKinds: ['connected_account'],
                brokerPresentation: { selectedTarget: null, eligibleTargets: [], selectedPool: null, eligiblePools: [] },
            } }),
        });
        if (namedRecovery) {
            harness.answer(serverId, '/v1/teams/members/get', { select: input => {
                const { membershipId } = TeamMemberGetInputV1Schema.parse(input);
                const member = roster.find(row => row.id === membershipId);
                if (!member) throw new Error('Expected a named audience member');
                return { body: member };
            } });
        }
        let saved: unknown;
        harness.answer(serverId, '/v4/connect/qualified/credential', { select: (_input, request) => {
            if (request.init?.method !== 'POST') return { body: saved };
            const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(JSON.parse(String(request.init.body)));
            saved = { ref, authenticationModeId: mutation.authenticationModeId,
                revisionSemantics: 'revisioned', credentialRevision: sourceVersion, configurationRevision: null,
                content: mutation.content, metadata: mutation.metadata };
            return { body: { success: true, credentialRevision: sourceVersion, configurationRevision: null } };
        } });
        const account = await captureLazyActionAccountContext(serverId, undefined, undefined, { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId });
        try {
            const entry = await prepareInstalledBrokerOAuthEntry({
                homeId: pin.homeId, accountId, credentials: hostedAccountCredentials,
                isCurrent: () => account.accountLifetime.isCurrent(), encryptionMode: 'e2ee',
            }, { ...pin, authorizeOrigin: 'https://provider.test', configurationValues: {}, entry: {
                ref, entryId: 'b6fce6ec-9a9b-437a-83e4-8f7976610b34', entryVersion: 1, authenticationModeId: 'oauth',
                destination: null, settings: {},
            } });
            if (!entry) throw new Error('Expected the App to sign the test credential');
            entry.close();
            await createUiConnectedAccountCredentialPersistence(account).writeBrokerCredential({
                ref, expectedCredentialRevision: null, expectedConfigurationRevision: null, kept: {
                    v: 1, entryDigest: entry.entryDigest,
                    signedEntry: { entry: entry.enrollment.entry, signature: entry.enrollment.signature },
                    completion: { accountId: 'provider-account', displayName: 'Provider' },
                },
            });
        } finally { account.dispose(); }
        const recipients = await Promise.all(['account-bob', 'account-lee'].map(async (recipient, index) => ({
            accountId: recipient, recipientMode: 'e2ee',
            signingPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(
                deriveAccountSigningSeedV2(new Uint8Array(32).fill(57 + index))), 'base64url'),
            fingerprint: 'published-pin-' + recipient, previous: null, storedSourceVersion: null,
        })));
        harness.answer(serverId, materialPath, { select: (input, request) => {
            expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1);
            const sourceMemberKey = 'source-member';
            if (request.init?.method === 'PUT') {
                const recipients = (input as { items: { recipientAccountId: string }[] }).items;
                return { body: { results: recipients.map(({ recipientAccountId }) =>
                    ({ status: 'stored', recipientAccountId, sourceVersion, sourceMemberKey })) } };
            }
            return { body: { resourceRevision: 2, sourceVersion, sourceMemberKey, recipients, nextCursor: null } };
        } });
        harness.answer(serverId, HOME_BROKER_PERMISSIONS_PATH_V1, { select: async input => {
            if (brokerFailure) {
                const { dispatchKvFeedChanges } = await import('@/sync/engine/socket/kvUpdateDispatcher');
                dispatchKvFeedChanges({ credentials: hostedAccountCredentials, keys: [TEAM_CREDENTIAL_SHARES_KV_KEY_V1], cursor: 1 });
                return { status: 503, body: { ok: false, errorCode: 'broker_unavailable', error: 'Broker unavailable' } };
            }
            return { body: { ok: true, results: BrokerPersonPermissionBatchV1Schema.parse(input).permissions.map(({ permission }) => ({ status: 201,
                body: { ok: true, permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) } })) } };
        } });

        if (shareAgain) {
            const recoveryId = 'team-credential-edit-share-again';
            await vi.waitFor(() => expect(screen.findByTestId(recoveryId)?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync(recoveryId);
            if (namedRecovery) {
                await vi.waitFor(() => expect(harness.requestsFor(HOME_BROKER_PERMISSIONS_PATH_V1).flatMap(request =>
                    BrokerPersonPermissionBatchV1Schema.parse(request.input).permissions.map(item => item.permission.subject),
                )).toMatchObject(recipients.map(({ accountId, signingPublicKey }) => ({
                    kind: 'person', teamId, resourceId, accountId, signingPublicKey,
                }))));
                await vi.waitFor(() => expect(harness.requestsFor(materialPath).filter(({ method }) => method === 'PUT')
                    .flatMap(request => (request.input as { items: { recipientAccountId: string }[] }).items)
                    .map(item => item.recipientAccountId)).toEqual(['account-bob', 'account-lee']));
                return;
            }
            await vi.waitFor(() => expect(harness.requestsFor(HOME_BROKER_PERMISSIONS_PATH_V1)).toHaveLength(1));
            await vi.waitFor(() => expect(screen.findByTestId(recoveryId)).toBeNull());
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('teams.credentials.errors.brokerUnavailable')));
            expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1);
            expect(routerBack).not.toHaveBeenCalled();
            return;
        }
        if (audience === 'everyone') {
            await screen.pressByTestIdAsync('team-credential-audience-everyone');
            await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        } else {
            const { Modal } = await import('@/modal');
            await screen.pressByTestIdAsync('team-credential-audience-add');
            const modal = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
            if (!modal?.component) throw new Error('Expected the Team audience picker');
            const picker = await renderScreen(React.createElement(modal.component, { ...modal.props, onClose: () => {} }));
            await vi.waitFor(() => expect(picker.findByTestId('team-credential-audience-pick-member:membership-bob')).not.toBeNull());
            await picker.pressByTestIdAsync('team-credential-audience-pick-member:membership-bob');
        }
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        await vi.waitFor(() => expect(harness.requestsFor(HOME_BROKER_PERMISSIONS_PATH_V1).flatMap(request =>
            BrokerPersonPermissionBatchV1Schema.parse(request.input).permissions.map(item => item.permission.subject),
        ), JSON.stringify({ text: screen.getTextContent(), requests: harness.requests.map(({ method, path }) => [method, path]) })).toMatchObject((audience === 'Bob' ? recipients.slice(0, 1) : recipients).map(({ accountId }) => ({
            kind: 'person', teamId, resourceId, accountId,
        }))));
        expect(harness.requestsFor(materialPath).filter(({ method }) => method === 'PUT')).toHaveLength(1);
    } finally { config.mockRestore(); }
});

const requestLimitCapabilities = {
    inferenceRequests: 'available', totalTokens: 'unavailable', costUsd: 'unavailable', limitCoverage: 'brokered_only',
} as const;

function usageLimit(id: string, subject?: string): TeamCredentialUsageLimitV1 {
    return {
        id,
        subjectKind: subject === undefined ? 'resource' : 'team_member',
        subjectId: subject ?? '',
        metric: 'inference_requests',
        period: 'month',
        maximum: '100',
        enabled: true,
        currentWindow: { recorded: '0', resetsAtUtc: '2026-02-01T00:00:00.000Z' },
    };
}

describe('TeamCredentialEditScreen limits', () => {
    it('saves a later-page rule while keeping changes from the first page', async () => {
        const { screen, mount } = await renderEditor({
            section: 'limits',
            roster: [],
            resourceOverrides: { usageCapabilities: requestLimitCapabilities },
            usageLimits: Array.from({ length: 51 }, (_, index) => usageLimit(`rule-${index + 1}`, `account-${index + 1}`)),
        });
        expect(harness.requestsFor(LIMITS_LIST_PATH)).toHaveLength(1);
        await screen.pressByTestIdAsync('team-credential-limit-edit:rule-2');
        act(() => screen.changeTextByTestId('team-credential-limit-maximum', '80'));
        await screen.pressByTestIdAsync('team-credential-limit-save');
        await screen.pressByTestIdAsync('team-credential-limit-remove:rule-1');
        await screen.pressByTestIdAsync('team-credential-limits-load-more');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-limit-edit:rule-51')).not.toBeNull());
        expect(harness.requestsFor(LIMITS_LIST_PATH).at(-1)?.input).toMatchObject({ cursor: 'rule-50' });
        expect(screen.findByTestId('team-credential-limit-edit:rule-1')).toBeNull();
        await screen.pressByTestIdAsync('team-credential-limit-edit:rule-51');
        act(() => screen.changeTextByTestId('team-credential-limit-maximum', '50'));
        await screen.pressByTestIdAsync('team-credential-limit-save');
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(routerBack).toHaveBeenCalledOnce());
        expect(lastCredentialUpdateInput().replacement?.usageLimitDelta).toEqual({
            deleteIds: ['rule-1'],
            upserts: [
                expect.objectContaining({ id: 'rule-2', maximum: '80' }),
                expect.objectContaining({ id: 'rule-51', maximum: '50' }),
            ],
        });

        await screen.unmount();
        const reopened = await mount();
        await vi.waitFor(() => expect(reopened.findByTestId('team-credential-limit-edit:rule-51')).not.toBeNull());
        expect(reopened.findByTestId('team-credential-limit-edit:rule-1')).toBeNull();
        await reopened.pressByTestIdAsync('team-credential-limit-edit:rule-51');
        expect(reopened.findByTestId('team-credential-limit-maximum')?.props.value).toBe('50');
    });

    it('replaces an open unsaved rule after removing the row before it', async () => {
        const { screen } = await renderEditor({
            section: 'limits',
            resourceOverrides: { usageCapabilities: requestLimitCapabilities },
            usageLimits: [usageLimit('monthly')],
        });
        await screen.pressByTestIdAsync('team-credential-limit-add');
        await screen.pressByTestIdAsync('team-credential-limit-period:week');
        act(() => screen.changeTextByTestId('team-credential-limit-maximum', '100'));
        await screen.pressByTestIdAsync('team-credential-limit-save');
        await screen.pressByTestIdAsync('team-credential-limit-edit:new-1');
        act(() => screen.changeTextByTestId('team-credential-limit-maximum', '50'));
        await screen.pressByTestIdAsync('team-credential-limit-remove:monthly');
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(routerBack).toHaveBeenCalledOnce());
        expect(lastCredentialUpdateInput().replacement?.usageLimitDelta).toEqual({
            deleteIds: ['monthly'],
            upserts: [expect.objectContaining({ period: 'week', maximum: '50' })],
        });
    });

    it('saves the open rule once and keeps incomplete input open on reopen', async () => {
        const { screen, mount } = await renderEditor({
            section: 'limits',
            resourceOverrides: { usageCapabilities: requestLimitCapabilities },
            usageLimits: [usageLimit('monthly')],
        });
        await screen.pressByTestIdAsync('team-credential-limit-edit:monthly');
        act(() => screen.changeTextByTestId('team-credential-limit-maximum', '50'));
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(routerBack).toHaveBeenCalledOnce());
        expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1);
        expect(lastCredentialUpdateInput().replacement?.usageLimitDelta?.upserts).toEqual([
            expect.objectContaining({ id: 'monthly', maximum: '50' }),
        ]);

        await screen.unmount();
        const reopened = await mount();
        await vi.waitFor(() => expect(reopened.findByTestId('team-credential-limit-edit:monthly')).not.toBeNull());
        await reopened.pressByTestIdAsync('team-credential-limit-edit:monthly');
        expect(reopened.findByTestId('team-credential-limit-maximum')?.props.value).toBe('50');
        act(() => reopened.changeTextByTestId('team-credential-limit-maximum', ''));
        expect(reopened.findByTestId('team-credential-limit-save')?.props.disabled).toBe(true);
        expect(reopened.findByTestId('team-credential-edit-save')?.props.disabled).toBe(true);
        expect(reopened.findByTestId('team-credential-limit-maximum')?.props.value).toBe('');
        expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1);
    });
});

beforeEach(async () => {
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetTeamActionClientForTests();
    resetMachinePoolSyncRuntimeForTests();
    resetMachinePoolProjectionForTests();
    administrationTarget.controller.reset();
    await harness.reset();
    await harness.selectHomes([]);
    routerBack.mockReset();
    routerReplace.mockReset();
    history.canGoBack = true;
    modalConfirm.mockReset().mockResolvedValue(true);
});

afterEach(() => {
    standardCleanup();
});

describe('TeamCredentialEditScreen readable copies', () => {
    const directShare = {
        unencryptedMembers: [{ teamMembershipId: 'membership-bob', displayName: 'Bob Stone' }],
        resourceOverrides: {
            deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] },
            allMembersAllowedRoutes: ['direct'],
        },
    } satisfies NonNullable<Parameters<typeof renderEditor>[0]>;

    it('shows direct access without a readable copies switch for a Plain Account', async () => {
        const { screen } = await renderEditor(directShare);
        expect(screen.findByTestId('team-credential-edit-save')).not.toBeNull();
        expect(screen.findAllByTestId('team-credential-edit:readable-copies')).toHaveLength(0);
    });

    async function encryptedDirectShare(missingShareRecord = false) {
        const dataKey = new Uint8Array(32).fill(27);
        const encryption = await createEncryptionFromAuthCredentials(encryptedAccountCredentials);
        const envelope = {
            encryptedDataKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'private-label' }), 'base64'),
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey),
        };
        const { content } = sealPrivateLabelV1({
            mode: 'e2ee', binding: teamCredentialDisplayNameBinding('resource-1'), value: 'Shared credential', dataKey,
            recipients: [{ accountId: 'account-ada', envelope }], randomBytes: length => new Uint8Array(length).fill(19),
        });
        return renderEditor({
            ...directShare, encryptedAccount: true, missingShareRecord,
            resourceOverrides: { ...directShare.resourceOverrides, displayName: { content, recipientEnvelope: envelope } },
        });
    }

    it('offers Share Again when the record is missing and still saves an audience change', async () => {
        const { screen, resource } = await encryptedDirectShare(true);
        expect(screen.findAllByTestId('team-credential-edit:readable-copies')).toHaveLength(0);
        await vi.waitFor(() => expect(findDeclaredRow(screen, 'team-credential-edit-share-again')?.props.disabled).toBe(false));

        await screen.pressByTestIdAsync('team-credential-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:remove');
        await screen.pressByTestIdAsync('team-credential-edit-share-again');
        expect(vi.mocked((await import('@/modal')).Modal.show).mock.lastCall?.[0]?.component).toBeDefined();
        expect(findDeclaredRow(screen, 'team-credential-audience-everyone')?.props.detail)
            .toBe(t('teams.credentials.audience.everyoneOff'));
        expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(0);
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH), JSON.stringify({
            text: screen.getTextContent(), requests: harness.requests.map(request => request.path),
        })).toHaveLength(1));
        await vi.waitFor(() => expect(routerBack).toHaveBeenCalledOnce());
        expect(lastCredentialUpdateInput()).toMatchObject({
            resourceId: resource.id,
            replacement: { allMembersAllowedRoutes: null },
        });
    });

    it('saves just the readable copies choice through the share update Action', async () => {
        const { screen, serverId, resource } = await encryptedDirectShare();
        await vi.waitFor(() => expect(findDeclaredRow(screen, 'team-credential-edit:readable-copies')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-edit:readable-copies');
        await screen.pressByTestIdAsync('team-credential-edit-save');

        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH), JSON.stringify({
            text: screen.getTextContent(), requests: harness.requests.map(request => request.path),
        })).toHaveLength(1));
        expect(lastCredentialUpdateInput()).toMatchObject({ resourceId: resource.id, expectedRevision: resource.revision });
        expect(lastCredentialUpdateInput()).not.toHaveProperty('replacement');
        await vi.waitFor(() => expect(routerBack).toHaveBeenCalledOnce());
        const account = await captureLazyActionAccountContext(serverId, undefined, undefined, { serverId, accountId: 'account-ada' });
        try {
            const host = await openTeamCredentialShareRecord(account);
            if (host.mode !== 'e2ee') throw new Error('Expected the encrypted share record');
            expect((await host.store.read()).shares).toContainEqual(expect.objectContaining({
                resourceId: resource.id, unencryptedRecipients: true,
            }));
        } finally {
            account.dispose();
        }
    });
});

describe('TeamCredentialEditScreen broker placement', () => {
    it('opens the shared credential after saving on a page that was opened by its address', async () => {
        history.canGoBack = false;
        const { screen } = await renderEditor({ resourceOverrides: { quotaVisible: true } });
        await screen.pressByTestIdAsync('team-credential-edit-quota-visible');
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith(expect.stringMatching(/\/team-1\/credentials\/resource-1$/u)));
        expect(routerBack).not.toHaveBeenCalled();
    });

    it('saves the sharer’s choice to hide remaining quota through the share update Action', async () => {
        const { screen } = await renderEditor({ resourceOverrides: { quotaVisible: true } });
        await screen.pressByTestIdAsync('team-credential-edit-quota-visible');
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        expect(lastCredentialUpdateInput()).toMatchObject({ resourceId: 'resource-1', expectedRevision: 3, quotaVisible: false });
        expect(lastCredentialUpdateInput()).not.toHaveProperty('replacement');
    });

    it.each(['succeeded', 'unreachable', 'not_visible'] as const)('waits for the exact administration read without requesting the recipient catalog (%s)', async (outcome) => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://recipient-editor.test', accountId: 'account-maya',
            teamsEnabled: true, credentialResourcesEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture() });
        const resource = teamCredentialResourceFixture({
            source: null,
            brokerPlacement: null,
            brokerPresentation: { selectedTarget: null, eligibleTargets: [], selectedPool: null, eligiblePools: [] },
            readiness: { kind: 'broker_unavailable' },
            recoveryAction: 'source_owner_action',
        });
        const exactRead = createDeferred<{ status?: number; body: typeof resource | { error: string } }>();
        harness.answer(serverId, CREDENTIAL_GET_PATH, { select: () => exactRead.promise });
        harness.answer(serverId, LIMITS_LIST_PATH, { body: { limits: [], nextCursor: null } });
        const { TeamCredentialEditScreen } = await import('./TeamCredentialEditScreen');
        const screen = await renderScreen(
            <TeamCredentialEditScreen serverId={serverId} teamId="team-1" resourceId={resource.id} />,
        );
        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_GET_PATH)).toHaveLength(1));
        expect(harness.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(0);

        expect(screen.findByTestId('team-credential-edit-unavailable')).toBeNull();
        expect(screen.findByTestId('team-credential-edit-loading')).not.toBeNull();

        if (outcome === 'not_visible') {
            await act(async () => exactRead.resolve({ status: 404, body: { error: 'not_found_or_not_visible' } }));
            await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-unavailable')).not.toBeNull());
            expect(screen.findByTestId('team-credential-edit-name')).toBeNull();
            return;
        }
        if (outcome === 'unreachable') {
            await act(async () => exactRead.resolve({ status: 503, body: { error: 'unavailable' } }));
            await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-resource-retry')).not.toBeNull());
            expect(screen.findByTestId('team-credential-edit-unavailable')).toBeNull();
            harness.answer(serverId, CREDENTIAL_GET_PATH, { body: resource });
            await screen.pressByTestIdAsync('team-credential-edit-resource-retry');
        } else {
            await act(async () => exactRead.resolve({ body: resource }));
        }
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-name')?.props.value).toBe('Claude Enterprise'));
        expect(screen.findByTestId('team-credential-edit-unavailable')).toBeNull();
        expect(screen.root.findAllByType('MachineAdministrationTargetSelector')).toHaveLength(0);
    });

    it.each([
        { status: 400, error: 'invalid_limit', message: 'teams.credentials.errors.invalidResourceRead' },
        { status: 400, error: 'token_limit_unavailable', message: 'teams.credentials.limits.tokenReadUnavailable' },
        { status: 400, error: 'cost_limit_unavailable', message: 'teams.credentials.limits.costReadUnavailable' },
        { status: 404, error: 'not_found_or_not_visible', message: 'teams.credentials.detail.notFound' },
        { status: 403, error: 'team_authentication_required', message: 'teams.credentials.errors.teamAuthenticationRequired', recovery: 'sign-in' },
        { status: 503, error: 'team_authentication_policy_unavailable', message: 'teams.credentials.externalApi.authenticationUnavailable' },
        { status: 503, error: 'feature_disabled', message: 'teams.credentials.errors.featureDisabled' },
        { status: 503, error: 'temporarily_unavailable', message: 'teams.errors.loadFailed', recovery: 'retry' },
    ] as const)('shows the saved limits refusal $error and only its recovery', async (scenario) => {
        routerPush.mockClear();
        const { screen, serverId } = await renderEditor({ section: 'limits', limitsRefusal: scenario });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t(scenario.message)));
        const recovery = 'recovery' in scenario ? scenario.recovery : null;
        expect(screen.findByTestId('team-credential-edit-limits-retry') !== null).toBe(recovery === 'retry');
        expect(screen.findByTestId('team-credential-edit-limits-sign-in') !== null).toBe(recovery === 'sign-in');
        if (recovery === 'sign-in') {
            await screen.pressByTestIdAsync('team-credential-edit-limits-sign-in');
            expect(routerPush).toHaveBeenCalledWith(expect.stringContaining(`/teams/team-1/sign-in?serverId=${serverId}`));
        }
        if (recovery === 'retry') {
            harness.answer(serverId, LIMITS_LIST_PATH, { body: { limits: [], nextCursor: null } });
            await screen.pressByTestIdAsync('team-credential-edit-limits-retry');
            await waitForHomeGovernance(() => expect(screen.findByTestId('team-credential-edit-save')).not.toBeNull());
        }
    });

    it.each([
        { confirmed: false, ask: false },
        { confirmed: true, ask: false },
        { confirmed: false, ask: true },
        { confirmed: true, ask: true },
    ])('uses one completed native source confirmation without asking twice ($confirmed/$ask)', async ({ confirmed, ask }) => {
        const { screen, serverId, resource } = await renderEditor({ sourceReadFails: true,
            approvalRequired: ask,
            resourceOverrides: { deliveryPolicy: { preferredAllowedModes: ['vendor-native'] } },
        });
        const source = teamCredentialSourceCandidateFixture().source;
        expect(source.kind).toBe('connected_pool');
        if (source.kind !== 'connected_pool') throw new Error('pool_fixture_required');
        const candidate = teamCredentialSourceCandidateFixture({ label: 'Fallbacks',
            source: { ...source, poolIncarnation: 'replacement-source' },
        });
        harness.answer(serverId, '/v1/teams/credential-resources/sources/list', {
            body: { candidates: [candidate], supportedKinds: ['connected_pool'], brokerPresentation: resource.brokerPresentation },
        });
        await screen.pressByTestIdAsync('team-credential-edit-source-retry');
        await vi.waitFor(() => expect(findDeclaredRow(screen, 'team-credential-create-source')?.props.disabled).toBe(false));
        const originalLabel = findDeclaredRow(screen, 'team-credential-create-source')?.props.detail;
        expect(originalLabel).not.toBe('Fallbacks');
        await screen.pressByTestIdAsync('team-credential-create-source');
        const { Modal } = await import('@/modal');
        // Modal is the system presentation boundary; the picker and draft owners remain real.
        const picker = vi.mocked(Modal.show).mock.calls.at(-1)?.[0] as unknown as Readonly<{
            props: { rootStep: { sections: readonly { options: readonly { id: string; label: string }[] }[] }; onSelect: (id: string) => void };
        }>;
        const option = picker.props.rootStep.sections.flatMap(section => section.options).find(row => row.label === 'Fallbacks');
        expect(option).toBeDefined();
        vi.mocked(Modal.confirm).mockClear().mockResolvedValueOnce(confirmed);
        await act(async () => picker.props.onSelect(option!.id));
        expect(Modal.confirm).not.toHaveBeenCalled();
        expect(findDeclaredRow(screen, 'team-credential-create-source')?.props.detail).toBe('Fallbacks');
        harness.answer(serverId, CREDENTIAL_UPDATE_PATH, { body: { resourceId: resource.id, revision: resource.revision + 1 } });
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-edit-save');
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(Modal.confirm).toHaveBeenCalledWith(t('teams.credentials.audience.directTitle'),
            t('teams.credentials.audience.directRecipientsUnset'), expect.objectContaining({ destructive: true }));
        if (confirmed) {
            await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        } else {
            expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(0);
            expect(findDeclaredRow(screen, 'team-credential-create-source')?.props.detail).toBe('Fallbacks');
            expect(routerBack).not.toHaveBeenCalled();
        }
        expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
    });

    it('keeps an existing unsupported source brokered-only when editing', async () => {
        const { screen } = await renderEditor({ resourceOverrides: { directExportSupport: 'unsupported' } });
        expect(screen.findByTestId('team-credential-edit-ceiling:direct_allowed')).toBeNull();
        expect(screen.findByTestId('team-credential-edit-ceiling:brokered_only')?.props.disabled).not.toBe(true);
        expect(screen.getTextContent()).toContain(t('teams.credentials.edit.directUnsupported'));
    });

    it.each(['save', 'restore', 'save from brokered'] as const)('uses the Gateway delivery ceiling or restores the saved source (%s)', async (action) => {
        const source = {
            v: 1, kind: 'connected_account', credentialIncarnation: 'vercel-account-incarnation',
            target: { kind: 'account', account: {
                service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' },
                accountId: 'vercel-team-one',
            } },
        } as const;
        const routes = action === 'save from brokered' ? ['brokered'] as const : ['brokered', 'direct'] as const;
        const { screen } = await renderEditor({
            resourceOverrides: {
                source, directExportSupport: 'supported',
                deliveryPolicy: { preferredAllowedModes: [...routes] },
                allMembersAllowedRoutes: [...routes],
            },
            beforeMount: (serverId) => harness.answer(serverId, '/v1/teams/credential-resources/sources/list', {
                body: {
                    candidates: [teamCredentialSourceCandidateFixture({
                        source, label: 'Vercel login', directExportSupport: 'supported', offeredByResourceId: 'resource-1',
                    })],
                    supportedKinds: ['connected_account'],
                    brokerPresentation: { selectedTarget: null, eligibleTargets: [], selectedPool: null, eligiblePools: [] },
                },
            }),
        });
        const { Modal } = await import('@/modal');
        const chooseVercelSource = async (choice: 'gateway' | 'account') => {
            await vi.waitFor(() => expect(findDeclaredRow(screen, 'team-credential-create-source')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('team-credential-create-source');
            const picker = vi.mocked(Modal.show).mock.calls.at(-1)?.[0] as unknown as Readonly<{
                props: { rootStep: { sections: readonly { options: readonly { id: string }[] }[] }; onSelect: (id: string) => void };
            }>;
            const options = picker.props.rootStep.sections.flatMap(section => section.options);
            expect(options).toHaveLength(2);
            const option = options[choice === 'gateway' ? 0 : 1]!;
            await act(async () => picker.props.onSelect(option.id));
        };
        const brokered = () => findDeclaredRow(screen, 'team-credential-edit-ceiling:brokered_only');
        const direct = () => findDeclaredRow(screen, 'team-credential-edit-ceiling:direct_allowed');

        await chooseVercelSource('gateway');
        expect(direct()).toBeNull();
        expect(brokered()?.props.selected).toBe(true);
        const save = () => screen.findByTestId('team-credential-edit-save');
        expect(save()?.props.disabled).toBe(false);

        if (action === 'restore') {
            await chooseVercelSource('account');
            expect(direct()?.props.selected).toBe(true);
            expect(brokered()?.props.selected).toBe(false);
            expect(save()?.props.disabled).toBe(true);
            expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(0);
            return;
        }

        await screen.pressByTestIdAsync('team-credential-edit-save');
        await waitForHomeGovernance(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        const replacement = lastCredentialUpdateInput().replacement;
        expect(replacement?.custodian).toMatchObject({
            source: { ...source, providerPurpose: { purpose: 'model-inference' } },
            deliveryPolicy: { preferredAllowedModes: ['brokered'] },
        });
        expect(replacement?.allMembersAllowedRoutes).toEqual(action === 'save' ? ['brokered'] : undefined);
    });

    it('renames an existing native resource without restating its disclosure or audience authority', async () => {
        const { screen, serverId, resource } = await renderEditor({ resourceOverrides: {
            deliveryPolicy: { preferredAllowedModes: ['vendor-native'] }, allMembersAllowedRoutes: ['vendor-native'],
        } });
        harness.answer(serverId, CREDENTIAL_UPDATE_PATH, { body: { resourceId: resource.id, revision: resource.revision + 1 } });
        act(() => screen.changeTextByTestId('team-credential-edit-name', 'Renamed key'));
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        const input = harness.requestsFor(CREDENTIAL_UPDATE_PATH)[0]?.input as { replacement: Record<string, unknown> };
        expect(input.replacement.displayName).toEqual(PrivateLabelStoredV1Schema.parse({
            content: { t: 'plain', v: 'Renamed key' }, recipients: [],
        }));
        expect(input.replacement).not.toHaveProperty('custodian');
        expect(input.replacement).not.toHaveProperty('allMembersAllowedRoutes');
        expect(input.replacement).not.toHaveProperty('groupGrants');
        expect(input.replacement).not.toHaveProperty('memberGrants');
        expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
    });

    it('retries an initial source read without replacing the resource draft', async () => {
        const { screen, serverId, resource } = await renderEditor({ sourceReadFails: true });
        act(() => screen.changeTextByTestId('team-credential-edit-name', 'Keep this draft'));
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-source-retry')).not.toBeNull());
        const candidate = teamCredentialSourceCandidateFixture({ label: 'Fallbacks' });
        harness.answer(serverId, '/v1/teams/credential-resources/sources/list', {
            body: { candidates: [candidate], supportedKinds: ['connected_pool'], brokerPresentation: resource.brokerPresentation },
        });
        await screen.pressByTestIdAsync('team-credential-edit-source-retry');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-source-retry')).toBeNull());
        expect(screen.findByTestId('team-credential-edit-name')?.props.value).toBe('Keep this draft');
        await vi.waitFor(() => expect(findDeclaredRow(screen, 'team-credential-create-source')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-create-source');
        const { Modal } = await import('@/modal');
        // The modal boundary records heterogeneous component configs; this assertion reads only the picker shape.
        const picker = vi.mocked(Modal.show).mock.calls.at(-1)?.[0] as unknown as Readonly<{
            props: {
                rootStep: { sections: readonly { options: readonly { id: string; label: string }[] }[] };
                onSelect: (id: string) => void;
            };
        }>;
        const option = picker.props.rootStep.sections.flatMap((section) => section.options).find((row) => row.label === 'Fallbacks');
        expect(option).toBeDefined();
        await act(async () => picker.props.onSelect(option!.id));
        expect(findDeclaredRow(screen, 'team-credential-create-source')?.props.detail).toBe('Fallbacks');
        expect(screen.findByTestId('team-credential-edit-name')?.props.value).toBe('Keep this draft');
    });

    it('composes exact Home eligibility with canonical Machine rows and preserves offline placement', async () => {
        const { screen } = await renderEditor({ placement: 'none' });
        const selector = brokerMachineSelector(screen);
        expect(selector.props.selection.pickerRows.map((row: { candidate: { target: { machineId: string } } }) => (
            row.candidate.target.machineId
        ))).toEqual(['machine-exact', 'machine-offline', 'machine-update']);
        expect(selector.props.resolveCandidatePresentation(selector.props.selection.candidates[0])).toMatchObject({
            title: 'Ada’s Mac mini',
            subtitle: expect.stringContaining('Home A'),
        });
        expect(selector.props.resolveCandidateAvailability(
            selector.props.selection.candidates.find((candidate: { target: { machineId: string } }) => candidate.target.machineId === 'machine-offline'),
        )).toMatchObject({ selectable: true });
        expect(selector.props.resolveCandidateAvailability(
            selector.props.selection.candidates.find((candidate: { target: { machineId: string } }) => candidate.target.machineId === 'machine-update'),
        )).toMatchObject({ selectable: false });

        selectBrokerMachine(screen, 'machine-offline');
        expect(brokerMachineSelector(screen).props.selection.selectedTarget.machineId).toBe('machine-offline');
    });

    it('saves a source-unavailable personal Machine Pool without deriving readiness from its connected members', async () => {
        const { screen, firstPoolId } = await renderEditor({ approvalRequired: true });
        const poolRow = findDeclaredRow(screen, `team-credential-edit-broker:machine_pool:${firstPoolId}`);
        expect(poolRow?.props.disabled).toBe(false);
        expect(poolRow?.props.detail).toContain('No machine available');

        await screen.pressByTestIdAsync(`team-credential-edit-broker:machine_pool:${firstPoolId}`);
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-edit-save');

        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH), JSON.stringify({
            text: screen.getTextContent(), requests: harness.requests.map(request => request.path),
        })).toHaveLength(1));
        expect(lastCredentialUpdateInput()).toMatchObject({
            resourceId: 'resource-1',
            expectedRevision: 3,
            replacement: {
                enabled: true,
                sessionUsePolicy: 'personal_allowed',
                requestPolicy: null,
                custodian: {
                    brokerPlacement: { kind: 'machine_pool', poolId: firstPoolId },
                },
                usageLimitDelta: { upserts: [], deleteIds: [] },
            },
        });
        expect(modalConfirm).toHaveBeenCalledOnce();
        expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
        const actionArgs = lastCredentialUpdateInput();
        expect(actionArgs.replacement).not.toHaveProperty('displayName');
        expect(actionArgs).not.toHaveProperty('source');
        expect(actionArgs).not.toHaveProperty('brokerPlacement');
    });

    it('keeps duplicate Pool names exact and accessible, including an unverified source decision', async () => {
        const { screen, firstPoolId, secondPoolId } = await renderEditor();
        await vi.waitFor(() => {
            expect(findDeclaredRow(screen, `team-credential-edit-broker:machine_pool:${firstPoolId}`)?.props.accessibilityLabel).toContain(firstPoolId);
            expect(findDeclaredRow(screen, `team-credential-edit-broker:machine_pool:${secondPoolId}`)?.props.accessibilityLabel).toContain(secondPoolId);
        });
        const first = findDeclaredRow(screen, `team-credential-edit-broker:machine_pool:${firstPoolId}`);
        const second = findDeclaredRow(screen, `team-credential-edit-broker:machine_pool:${secondPoolId}`);
        expect(first?.props.title).toBe('Development');
        expect(second?.props.title).toBe('Development');
        expect(first?.props.accessibilityLabel).not.toBe(second?.props.accessibilityLabel);
        expect(first?.props.accessibilityLabel).toContain(firstPoolId);
        expect(second?.props.accessibilityLabel).toContain(secondPoolId);
        expect(second?.props.detail).toContain('Not verified');
    });

    it('hides only Machine Pool choices when the Pool feature is unsupported', async () => {
        const { screen, firstPoolId } = await renderEditor({ poolsEnabled: false });
        const testIds = collectRenderedTestIds(screen.tree.toJSON());
        expect(brokerMachineSelector(screen).props.selection.pickerRows).toHaveLength(3);
        expect(testIds).not.toContain(`team-credential-edit-broker:machine_pool:${firstPoolId}`);
    });

    it('keeps the server-projected current Pool visible when Pool operations are unsupported', async () => {
        const { screen, firstPoolId } = await renderEditor({ poolsEnabled: false, placement: 'pool' });
        const currentPool = findDeclaredRow(screen, `team-credential-edit-broker:machine_pool:${firstPoolId}`);
        expect(currentPool?.props.title).toBe('Development');
        expect(currentPool?.props.detail).toBe('Machine pools are unavailable on this Home. Update or enable them on the Home to continue.');
        expect(currentPool?.props.accessibilityLabel).toContain('Machine pools are unavailable');
        expect(currentPool?.props.selected).toBe(true);
        expect(currentPool?.props.disabled).toBe(true);
        expect(brokerMachineSelector(screen).props.selection.pickerRows).toHaveLength(3);
    });

    it('shows the repairable choose-location state when placement is null', async () => {
        const { screen } = await renderEditor({ placement: 'none' });
        const selector = brokerMachineSelector(screen);
        expect(selector.props.selection.selectedTarget).toBeNull();
        expect(selector.props.unselectedTitle).toContain('Choose a machine');
    });

    it('preserves its Pool draft across refresh and adopts the current Pool only on explicit reload', async () => {
        const { screen, firstPoolId, secondPoolId, resource, serverId } = await renderEditor();
        await vi.waitFor(() => expect(findDeclaredRow(screen, `team-credential-edit-broker:machine_pool:${firstPoolId}`)).not.toBeNull());
        await screen.pressByTestIdAsync(`team-credential-edit-broker:machine_pool:${firstPoolId}`);

        act(() => applyTeamCredentialResource({
            scope: { serverId, accountId: 'account-ada' },
            address: { serverId, teamId: 'team-1' },
            resource: {
                ...resource,
                revision: 4,
                brokerPlacement: { kind: 'machine_pool', poolId: secondPoolId },
                brokerPresentation: {
                    ...resource.brokerPresentation,
                    selectedPool: resource.brokerPresentation.eligiblePools[1]!,
                },
            },
            observedAt: 4,
        }));

        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-reload')).not.toBeNull());
        expect(findDeclaredRow(screen, `team-credential-edit-broker:machine_pool:${firstPoolId}`)?.props.selected).toBe(true);
        expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(true);

        await screen.pressByTestIdAsync('team-credential-edit-reload');
        expect(findDeclaredRow(screen, `team-credential-edit-broker:machine_pool:${secondPoolId}`)?.props.selected).toBe(true);
        expect(findDeclaredRow(screen, `team-credential-edit-broker:machine_pool:${firstPoolId}`)?.props.selected).toBe(false);
    });

    it('does not enumerate a custodian’s private Pools to another Team manager', async () => {
        const { screen, firstPoolId } = await renderEditor({ sourceOwner: false });
        const testIds = collectRenderedTestIds(screen.tree.toJSON());
        expect(testIds).not.toContain(`team-credential-edit-broker:machine_pool:${firstPoolId}`);
        expect(screen.root.findAllByType('MachineAdministrationTargetSelector')).toHaveLength(0);
    });

    it('omits masked custodian authority from a manager replacement save', async () => {
        const { screen } = await renderEditor({ sourceOwner: false, approvalRequired: true });

        act(() => screen.changeTextByTestId('team-credential-edit-name', 'Manager-visible name'));
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-edit-save');

        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        expect(modalConfirm).toHaveBeenCalledOnce();
        expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
        const actionArgs = lastCredentialUpdateInput();
        expect(actionArgs.replacement).toMatchObject({
            displayName: PrivateLabelStoredV1Schema.parse({ content: { t: 'plain', v: 'Manager-visible name' }, recipients: [] }),
            requestPolicy: null,
            usageLimitDelta: { upserts: [], deleteIds: [] },
        });
        expect(actionArgs.replacement).not.toHaveProperty('custodian');
    });

    it('keeps the editor draft visible when a resource refresh fails and offers an exact retry', async () => {
        const { screen, serverId } = await renderEditor();
        act(() => screen.changeTextByTestId('team-credential-edit-name', 'Draft name'));
        harness.answer(serverId, CREDENTIAL_GET_PATH, { status: 503, body: { error: 'unavailable' } });
        const { refreshTeamCredentialResource } = await import('@/sync/engine/teams/teamsDirectoryEngine');

        await refreshTeamCredentialResource(
            { serverId, accountId: 'account-ada' },
            { serverId, teamId: 'team-1' },
            'resource-1',
        );

        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-resource-retry')).not.toBeNull());
        expect(screen.findByTestId('team-credential-edit-name')?.props.value).toBe('Draft name');
    });

    it('keeps broker Machines in the canonical selector and Pools in their own named group', async () => {
        const { screen, firstPoolId, secondPoolId } = await renderEditor({ placement: 'none' });
        await vi.waitFor(() => expect(brokerChoiceTestIds(screen)).toContain(`team-credential-edit-broker:machine_pool:${firstPoolId}`));

        const group = brokerLocationRadioGroup(screen);
        expect(group.props['aria-label'] ?? group.props.accessibilityLabel).toBe('My machine pools');
        expect(brokerChoiceTestIds(screen)).toEqual([
            `team-credential-edit-broker:machine_pool:${firstPoolId}`,
            `team-credential-edit-broker:machine_pool:${secondPoolId}`,
        ]);
        expect(checkedBrokerChoiceTestIds(screen)).toEqual([]);
        expect(brokerMachineSelector(screen).props.selection.pickerRows).toHaveLength(3);
    });

    it('checks the unavailable Pool only while the draft still points at it', async () => {
        const { screen, firstPoolId } = await renderEditor({ poolsEnabled: false, placement: 'pool' });
        const staleTestId = `team-credential-edit-broker:machine_pool:${firstPoolId}`;
        expect(checkedBrokerChoiceTestIds(screen)).toEqual([staleTestId]);

        selectBrokerMachine(screen, 'machine-exact');
        expect(checkedBrokerChoiceTestIds(screen)).toEqual([]);
        expect(brokerMachineSelector(screen).props.selection.selectedTarget.machineId).toBe('machine-exact');
        expect(findDeclaredRow(screen, staleTestId)?.props.selected).toBe(false);
    });

    it('keeps an unsaved Pool draft checked after a refresh removes it from the live catalog', async () => {
        const { screen, secondPoolId, serverId } = await renderEditor();
        const draftTestId = `team-credential-edit-broker:machine_pool:${secondPoolId}`;
        await screen.pressByTestIdAsync(draftTestId);
        expect(checkedBrokerChoiceTestIds(screen)).toEqual([draftTestId]);

        act(() => storage.getState().removeMachinePool(secondPoolId, {
            sourceServerId: serverId,
            sourceAccountId: 'account-ada',
        }));

        expect(checkedBrokerChoiceTestIds(screen)).toEqual([draftTestId]);
        const draftRow = findDeclaredRow(screen, draftTestId);
        expect(draftRow?.props.title).toBe('Development');
        expect(draftRow?.props.disabled).toBe(true);
        expect(draftRow?.props.accessibilityLabel).toContain(secondPoolId);

        selectBrokerMachine(screen, 'machine-exact');
        expect(checkedBrokerChoiceTestIds(screen)).toEqual([]);
        expect(brokerMachineSelector(screen).props.selection.selectedTarget.machineId).toBe('machine-exact');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain(draftTestId);
    });

    it('keeps exactly one checked choice when the saved Pool and the draft Pool are both unavailable', async () => {
        const { screen, firstPoolId, secondPoolId, serverId } = await renderEditor({ placement: 'pool' });
        await screen.pressByTestIdAsync(`team-credential-edit-broker:machine_pool:${secondPoolId}`);

        act(() => {
            const scope = { sourceServerId: serverId, sourceAccountId: 'account-ada' };
            storage.getState().removeMachinePool(firstPoolId, scope);
            storage.getState().removeMachinePool(secondPoolId, scope);
        });

        expect(brokerChoiceTestIds(screen)).toEqual([
            `team-credential-edit-broker:machine_pool:${firstPoolId}`,
            `team-credential-edit-broker:machine_pool:${secondPoolId}`,
        ]);
        expect(checkedBrokerChoiceTestIds(screen))
            .toEqual([`team-credential-edit-broker:machine_pool:${secondPoolId}`]);
        expect(findDeclaredRow(screen, `team-credential-edit-broker:machine_pool:${firstPoolId}`)?.props.disabled)
            .toBe(true);
    });

    it('saves the replacement location chosen over an unavailable Pool and keeps the edited name', async () => {
        const { screen } = await renderEditor({
            approvalRequired: true,
            poolsEnabled: false,
            placement: 'pool',
        });
        act(() => screen.changeTextByTestId('team-credential-edit-name', 'Repaired credential'));

        selectBrokerMachine(screen, 'machine-exact');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-edit-save');

        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        expect(modalConfirm).toHaveBeenCalledOnce();
        expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
        expect(lastCredentialUpdateInput()).toMatchObject({
            resourceId: 'resource-1',
            expectedRevision: 3,
            replacement: {
                enabled: true,
                displayName: PrivateLabelStoredV1Schema.parse({ content: { t: 'plain', v: 'Repaired credential' }, recipients: [] }),
                sessionUsePolicy: 'personal_allowed',
                requestPolicy: null,
                custodian: {
                    brokerPlacement: { kind: 'machine', machineId: 'machine-exact' },
                },
                usageLimitDelta: { upserts: [], deleteIds: [] },
            },
        });
        const actionArgs = lastCredentialUpdateInput();
        expect(actionArgs).not.toHaveProperty('displayName');
        expect(actionArgs).not.toHaveProperty('brokerPlacement');
        expect(actionArgs.replacement).not.toHaveProperty('allMembersAllowedRoutes');
        expect(actionArgs.replacement).not.toHaveProperty('groupGrants');
        expect(actionArgs.replacement).not.toHaveProperty('memberGrants');
    });

    it.each([false, true])('renames an unchanged native share without a disclosure confirmation (reselect=%s)', async (reselect) => {
        const { screen, serverId, resource } = await renderEditor({
            sourceReadFails: reselect,
            resourceOverrides: {
                deliveryPolicy: { preferredAllowedModes: ['vendor-native', 'brokered'] },
                allMembersAllowedRoutes: ['vendor-native', 'brokered'],
            },
        });
        if (reselect) {
            if (resource.source === null) throw new Error('source_fixture_required');
            const candidate = teamCredentialSourceCandidateFixture({
                label: 'Current native source', source: resource.source, offeredByResourceId: resource.id,
            });
            harness.answer(serverId, '/v1/teams/credential-resources/sources/list', {
                body: { candidates: [candidate], supportedKinds: [candidate.source.kind], brokerPresentation: resource.brokerPresentation },
            });
            await screen.pressByTestIdAsync('team-credential-edit-source-retry');
            await vi.waitFor(() => expect(findDeclaredRow(screen, 'team-credential-create-source')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('team-credential-create-source');
            const { Modal } = await import('@/modal');
            const picker = vi.mocked(Modal.show).mock.calls.at(-1)?.[0] as unknown as Readonly<{
                props: { rootStep: { sections: readonly { options: readonly { id: string }[] }[] }; onSelect: (id: string) => void };
            }>;
            const option = picker.props.rootStep.sections.flatMap(section => section.options)[0];
            expect(option).toBeDefined();
            await act(async () => picker.props.onSelect(option!.id));
            expect(modalConfirm).not.toHaveBeenCalled();
        }
        act(() => screen.changeTextByTestId('team-credential-edit-name', 'Renamed native credential'));
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await waitForHomeGovernance(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        expect(lastCredentialUpdateInput().replacement).toMatchObject({ displayName: PrivateLabelStoredV1Schema.parse({
            content: { t: 'plain', v: 'Renamed native credential' }, recipients: [],
        }) });
        expect(lastCredentialUpdateInput().replacement).not.toHaveProperty('custodian');
        expect(modalConfirm).not.toHaveBeenCalled();
        expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
    });

    it.each([false, true])('preserves native policy order and migrates only a legacy label (legacy=%s)', async (legacy) => {
        const { screen, resource, serverId } = await renderEditor({
            approvalRequired: true,
            resourceOverrides: {
                deliveryPolicy: { preferredAllowedModes: ['vendor-native', 'brokered'] },
                allMembersAllowedRoutes: ['vendor-native', 'brokered'],
                ...(legacy ? { displayName: { ...teamCredentialResourceFixture().displayName, legacyPlaintext: true } } : {}),
            },
        });
        expect(findDeclaredRow(screen, 'team-credential-edit-ceiling:brokered_only')?.props.disabled).toBe(true);
        expect(findDeclaredRow(screen, 'team-credential-edit-ceiling:direct_allowed')?.props.disabled).toBe(true);
        const renamed = { t: 'plain', v: 'Current shared name' } as const;
        harness.answer(serverId, CREDENTIAL_GET_PATH, {
            body: { ...resource, displayName: { ...resource.displayName, content: renamed } },
        });
        const { refreshTeamCredentialResource } = await import('@/sync/engine/teams/teamsDirectoryEngine');
        await act(async () => {
            await refreshTeamCredentialResource({ serverId, accountId: 'account-ada' }, { serverId, teamId: 'team-1' }, resource.id);
        });
        selectBrokerMachine(screen, 'machine-offline');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        expect(modalConfirm).toHaveBeenCalledOnce();
        expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
        expect(harness.requestsFor(PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH)).toHaveLength(legacy ? 1 : 0);
        const input = lastCredentialUpdateInput();
        expect(input.replacement).toMatchObject({
            custodian: { source: resource.source, deliveryPolicy: { preferredAllowedModes: ['vendor-native', 'brokered'] },
                brokerPlacement: { kind: 'machine', machineId: 'machine-offline' } },
        });
        expect(input.replacement).toMatchObject({ sessionUsePolicy: resource.sessionUsePolicy, requestPolicy: resource.requestPolicy });
        if (legacy) {
            expect(input.replacement).toHaveProperty('displayName', PrivateLabelStoredV1Schema.parse({
                content: renamed, recipients: [],
            }));
        } else {
            expect(input.replacement).not.toHaveProperty('displayName');
        }
        expect(input.replacement).not.toHaveProperty('disclosureCeiling');
        expect(input.replacement).not.toHaveProperty('allMembersDeliveryMode');
    });

    it('submits only custodian authority when manager fields are masked', async () => {
        const { screen, resource } = await renderEditor({
            approvalRequired: true,
            resourceOverrides: { capabilities: {
                ...teamCredentialResourceFixture().capabilities,
                managePolicy: false, manageAudience: false, manageLimits: false,
            } },
        });
        selectBrokerMachine(screen, 'machine-offline');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        expect(modalConfirm).toHaveBeenCalledOnce();
        expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
        expect(lastCredentialUpdateInput()).toMatchObject({
            resourceId: resource.id, expectedRevision: resource.revision, replacement: {
                custodian: { source: resource.source, deliveryPolicy: resource.deliveryPolicy,
                    brokerPlacement: { kind: 'machine', machineId: 'machine-offline' } },
            },
        });
        const input = lastCredentialUpdateInput();
        expect(Object.keys(input.replacement!)).toEqual(['custodian']);
    });

    it('keeps a Pool projection failure actionable and preserves the credential draft while retrying', async () => {
        const { screen, serverId } = await renderEditor();
        await vi.waitFor(() => expect(brokerChoiceTestIds(screen)).toHaveLength(2));
        const response = createDeferred<void>();
        const listPath = machinePoolActionEndpointPathV1('machines.pools.list');
        const priorReads = harness.requestsFor(listPath).length;
        const retainedPools = storage.getState().machinePoolListByServerId[serverId];
        if (!retainedPools) throw new Error('Expected the settled Pool list before retrying');
        const retainedChoices = brokerChoiceTestIds(screen);
        harness.answer(serverId, listPath, {
            body: MachinePoolListOutputV1Schema.parse({ pools: retainedPools.map(row => ({
                ...row, pool: { ...row.pool, name: {
                    kind: 'available', label: { content: { t: 'plain', v: row.pool.name }, recipientEnvelope: null },
                } },
            })) }),
            respondAfter: response.promise,
        });
        act(() => screen.changeTextByTestId('team-credential-edit-name', 'Draft name'));
        act(() => storage.getState().setMachinePoolListStatus(serverId, 'error'));

        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-broker:machine_pool:retry')).not.toBeNull());
        const retry = findDeclaredRow(screen, 'team-credential-edit-broker:machine_pool:retry');
        expect(retry?.props.disabled).not.toBe(true);
        expect(retry?.props.accessibilityLabel).toBe('Retry: My machine pools');

        try {
            await screen.pressByTestIdAsync('team-credential-edit-broker:machine_pool:retry');
            await vi.waitFor(() => expect(harness.requestsFor(listPath)).toHaveLength(priorReads + 1));
            // A hydrated Pool list stays painted during a background retry.
            expect(storage.getState().machinePoolListByServerId[serverId]).toEqual(retainedPools);
            expect(brokerChoiceTestIds(screen)).toEqual(retainedChoices);
            expect(screen.findByTestId('team-credential-edit-broker:machine_pool:loading')).toBeNull();
            expect(screen.findByTestId('team-credential-edit-name')?.props.value).toBe('Draft name');
        } finally {
            await act(async () => response.resolve());
        }
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-broker:machine_pool:retry')).toBeNull());
        expect(screen.findByTestId('team-credential-edit-name')?.props.value).toBe('Draft name');
    });

    it('updates automation consent for the existing brokered Team audience', async () => {
        let allowed = false;
        const { screen, resource } = await renderEditor({
            section: 'access', resourceOverrides: { allMembersAllowedRoutes: ['brokered'] },
            automationScopeBoundary: { current: () => allowed, allow: () => { allowed = true; } },
        });
        const { Switch } = await import('@/components/ui/forms/Switch');
        const { invokeTestInstanceHandler } = await import('@/dev/testkit/render/renderScreen');
        const { TEAM_CREDENTIAL_ACTION_PATHS_V1 } = await import('@happier-dev/protocol/teams/credentials/actionsV1');
        const audiencePath = TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.audience.set'];
        const grant = { kind: 'team' };
        await waitForHomeGovernance(() => expect(harness.requestsFor(CREDENTIAL_GET_PATH).map(request => request.input))
            .toContainEqual({ resourceId: resource.id, includeAutomationScopes: true }));
        const toggle = () => screen.findAllByType(Switch)
            .find(node => node.props.testID === 'team-credential-automation-scope-everyone');
        await vi.waitFor(() => expect(toggle()?.props).toMatchObject({ value: false, disabled: false }));
        await act(async () => { invokeTestInstanceHandler(toggle()!, 'onValueChange', true); });
        await vi.waitFor(() => expect(toggle()?.props.value).toBe(true));
        expect(harness.requestsFor(audiencePath)).toMatchObject([{ input: {
            resourceId: resource.id, expectedRevision: resource.revision,
            allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [],
            automationScope: { grant, allowed: true },
        } }]);
    });

    it('refreshes automation consent after a Team change at the same revision', async () => {
        let allowed = false;
        const { screen, serverId, resource } = await renderEditor({
            section: 'access', resourceOverrides: { allMembersAllowedRoutes: ['brokered'] },
            automationScopeBoundary: { current: () => allowed, allow: () => { allowed = true; } },
        });
        const { Switch } = await import('@/components/ui/forms/Switch');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } = await import('@happier-dev/protocol/changes');
        const toggle = () => screen.findAllByType(Switch)
            .find(node => node.props.testID === 'team-credential-automation-scope-everyone');
        await vi.waitFor(() => expect(toggle()?.props).toMatchObject({ value: false, disabled: false }));

        const { getTeamCredentialResourceSnapshot } = await import('@/sync/store/teams/teamsSnapshots');
        const exact = () => getTeamCredentialResourceSnapshot({ serverId, accountId: 'account-ada' }, { serverId, teamId: resource.teamId }, resource.id);
        await waitForHomeGovernance(() => expect(exact()?.status).toBe('ready'));
        allowed = true;
        await act(async () => publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { teamIds: [resource.teamId] }));
        await waitForHomeGovernance(() => expect(exact()?.data).toMatchObject({
            revision: resource.revision, automationScopes: [{ grant: { kind: 'team' }, allowed: true }],
        }));
        await vi.waitFor(() => expect(toggle()?.props.value).toBe(true));
    });

    it('keeps the form and its typed name while somebody else’s change is read, and saves afterwards', async () => {
        const { screen, serverId, resource } = await renderEditor({
            resourceOverrides: { allMembersAllowedRoutes: ['brokered'] },
            automationScopeBoundary: { current: () => false, allow: () => undefined },
        });
        const { Switch } = await import('@/components/ui/forms/Switch');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } = await import('@happier-dev/protocol/changes');
        const { getTeamSnapshot, getTeamCredentialResourceSnapshot } = await import('@/sync/store/teams/teamsSnapshots');
        const scope = { serverId, accountId: 'account-ada' };
        const address = { serverId, teamId: 'team-1' };
        const teamStale = () => getTeamSnapshot(scope, address)?.stale;
        const resourceStale = () => getTeamCredentialResourceSnapshot(scope, address, resource.id)?.stale;
        const toggle = () => screen.findAllByType(Switch)
            .find(node => node.props.testID === 'team-credential-automation-scope-everyone');
        await vi.waitFor(() => expect(toggle()?.props).toMatchObject({ value: false, disabled: false }));
        act(() => screen.changeTextByTestId('team-credential-edit-name', 'Half-typed'));
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(false));

        const teamAnswer = createDeferred<void>();
        const resourceAnswer = createDeferred<void>();
        harness.answer(serverId, TEAM_GET_PATH, {
            respondAfter: teamAnswer.promise, body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });
        harness.answer(serverId, CREDENTIAL_GET_PATH, {
            respondAfter: resourceAnswer.promise,
            body: { ...resource, automationScopes: [{ grant: { kind: 'team' }, allowed: true }] },
        });
        const expectFormWaiting = async () => {
            expect(screen.findByTestId('team-credential-edit-forbidden')).toBeNull();
            expect(screen.findByTestId('team-credential-edit-name')?.props).toMatchObject({ value: 'Half-typed', editable: true });
            expect(screen.getTextContent()).not.toContain(t('teams.credentials.approvalPending'));
            expect(toggle()?.props.disabled).toBe(true);
            expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(true);
        };
        await act(async () => publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { teamIds: ['team-1'] }));
        await vi.waitFor(() => expect([teamStale(), resourceStale()]).toEqual([true, true]));
        await expectFormWaiting();
        // The Team's own answer comes first; the credential is still being read.
        await act(async () => teamAnswer.resolve());
        await waitForHomeGovernance(() => expect(teamStale()).toBe(false));
        await expectFormWaiting();

        await act(async () => resourceAnswer.resolve());
        await vi.waitFor(() => expect(toggle()?.props).toMatchObject({ value: true, disabled: false }));
        expect(screen.findByTestId('team-credential-edit-name')?.props.value).toBe('Half-typed');
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        expect(lastCredentialUpdateInput().replacement?.displayName?.content).toEqual({ t: 'plain', v: 'Half-typed' });
    });

    it('follows a new name at the same version, unless someone is typing one', async () => {
        const named = (v: string) => ({ content: { t: 'plain' as const, v }, recipientEnvelope: null });
        const { screen, serverId, resource } = await renderEditor({ resourceOverrides: { displayName: named('Alpha') } });
        const { refreshTeamCredentialResource } = await import('@/sync/engine/teams/teamsDirectoryEngine');
        const answerName = async (name: string) => {
            harness.answer(serverId, CREDENTIAL_GET_PATH, { body: { ...resource, displayName: named(name) } });
            await act(async () => {
                await refreshTeamCredentialResource({ serverId, accountId: 'account-ada' }, { serverId, teamId: 'team-1' }, resource.id);
            });
        };
        const shownName = () => screen.findByTestId('team-credential-edit-name')?.props.value;
        expect(shownName()).toBe('Alpha');

        await answerName('Beta');
        await vi.waitFor(() => expect(shownName()).toBe('Beta'));
        expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(true);

        act(() => screen.changeTextByTestId('team-credential-edit-name', 'Half-typed'));
        await answerName('Gamma');
        expect(shownName()).toBe('Half-typed');
    });

    it('keeps a name it just saved while the kept answer still holds the earlier one', async () => {
        const named = (v: string) => ({ content: { t: 'plain' as const, v }, recipientEnvelope: null });
        const { screen, serverId, resource } = await renderEditor({ resourceOverrides: { displayName: named('Alpha') } });
        const { refreshTeamCredentialResource } = await import('@/sync/engine/teams/teamsDirectoryEngine');
        // A name alone leaves the version where it was.
        harness.answer(serverId, CREDENTIAL_UPDATE_PATH, { body: { resourceId: resource.id, revision: resource.revision } });
        act(() => screen.changeTextByTestId('team-credential-edit-name', 'Beta'));
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(routerBack).toHaveBeenCalled());
        const shownName = () => screen.findByTestId('team-credential-edit-name')?.props.value;
        expect(shownName()).toBe('Beta');

        await act(async () => {
            await refreshTeamCredentialResource({ serverId, accountId: 'account-ada' }, { serverId, teamId: 'team-1' }, resource.id);
        });
        expect(shownName()).toBe('Beta');
    });

    it('still refuses the form once the Team is archived', async () => {
        const { screen, serverId } = await renderEditor();
        act(() => applyTeamProjection({
            scope: { serverId, accountId: 'account-ada' }, address: { serverId, teamId: 'team-1' },
            team: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}), archivedAt: 5 }), observedAt: Date.now() + 1,
        }));
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-forbidden')).not.toBeNull());
        expect(screen.findByTestId('team-credential-edit-name')).toBeNull();
    });

    it('keeps the refreshed name when saving Access', async () => {
        const { screen, serverId, resource } = await renderEditor({
            section: 'access',
            resourceOverrides: { displayName: { content: { t: 'plain', v: 'Alpha' }, recipientEnvelope: null } },
        });
        const { refreshTeamCredentialResource } = await import('@/sync/engine/teams/teamsDirectoryEngine');
        harness.answer(serverId, CREDENTIAL_GET_PATH, {
            body: { ...resource, displayName: { ...resource.displayName, content: { t: 'plain', v: 'Beta' } } },
        });
        await act(async () => {
            await refreshTeamCredentialResource({ serverId, accountId: 'account-ada' }, { serverId, teamId: 'team-1' }, resource.id);
        });

        await screen.pressByTestIdAsync('team-credential-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        expect(lastCredentialUpdateInput().replacement).toMatchObject({ allMembersAllowedRoutes: ['brokered'] });
        expect(lastCredentialUpdateInput().replacement).not.toHaveProperty('displayName');
    });

    it('shows the values saved since when only an older row was held, without a conflict', async () => {
        const { screen } = await renderEditor({
            section: 'access',
            resourceOverrides: { revision: 4, allMembersAllowedRoutes: ['brokered'] },
            heldFromList: { revision: 3, allMembersAllowedRoutes: null },
        });
        await vi.waitFor(() => expect(findDeclaredRow(screen, 'team-credential-audience-everyone')?.props.detail).toBe(t('teams.credentials.delivery.brokered')));
        expect(screen.getTextContent()).not.toContain(t('teams.credentials.edit.conflict'));
        expect(screen.findByTestId('team-credential-edit-reload')).toBeNull();
    });

    it('replaces untouched Limits with a newer version and saves from there', async () => {
        const { screen, serverId, resource } = await renderEditor({
            section: 'limits', resourceOverrides: { usageCapabilities: requestLimitCapabilities }, usageLimits: [usageLimit('monthly')],
        });
        harness.answer(serverId, LIMITS_LIST_PATH, { body: { limits: [{ ...usageLimit('monthly'), maximum: '70' }], nextCursor: null } });
        const newer = { ...resource, revision: resource.revision + 1 };
        harness.answer(serverId, CREDENTIAL_GET_PATH, { body: newer });
        act(() => applyTeamCredentialResource({
            scope: { serverId, accountId: 'account-ada' }, address: { serverId, teamId: 'team-1' }, resource: newer, observedAt: 4,
        }));
        expect(screen.getTextContent()).not.toContain(t('teams.credentials.edit.conflict'));
        await vi.waitFor(() => expect(findDeclaredRow(screen, 'team-credential-limit-edit:monthly')?.props.subtitle).toContain('70'));
        await screen.pressByTestIdAsync('team-credential-limit-edit:monthly');
        act(() => screen.changeTextByTestId('team-credential-limit-maximum', '50'));
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(routerBack).toHaveBeenCalledOnce());
        expect(lastCredentialUpdateInput().expectedRevision).toBe(newer.revision);
    });

    it('does not present its own acknowledged Access save as another writer’s change', async () => {
        const { screen, serverId, resource } = await renderEditor({ section: 'access' });
        const revision = resource.revision + 1;
        harness.answer(serverId, CREDENTIAL_UPDATE_PATH, { select: () => {
            harness.answer(serverId, CREDENTIAL_GET_PATH, { body: { ...resource, revision, allMembersAllowedRoutes: ['brokered'] } });
            return { body: { resourceId: resource.id, revision } };
        } });

        await screen.pressByTestIdAsync('team-credential-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(routerBack).toHaveBeenCalled());
        const { refreshTeamCredentialResource } = await import('@/sync/engine/teams/teamsDirectoryEngine');
        await act(async () => {
            await refreshTeamCredentialResource({ serverId, accountId: 'account-ada' }, { serverId, teamId: 'team-1' }, resource.id);
        });

        const { t } = await import('@/text');
        expect(screen.getTextContent()).not.toContain(t('teams.credentials.edit.conflict'));
    });

    it.each([
        { placement: null, reason: 'Runs through: Not chosen' },
        { placement: { kind: 'machine', machineId: 'machine-broker' }, reason: 'can’t be reached right now' },
    ] as const)('says why a shared credential can’t run through Happier yet ($reason)', async ({ placement, reason }) => {
        const { screen, serverId } = await renderEditor({ section: 'access', resourceOverrides: { brokerPlacement: placement } });
        harness.answer(serverId, CREDENTIAL_UPDATE_PATH, { status: 409, body: { error: 'broker_unavailable' } });

        await screen.pressByTestIdAsync('team-credential-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        await screen.pressByTestIdAsync('team-credential-edit-save');

        await vi.waitFor(() => expect(screen.getTextContent()).toContain(reason));
        expect(routerBack).not.toHaveBeenCalled();
    });

    it('shows a focused Access save refusal, which the full editor’s name group could never render', async () => {
        const { screen, serverId } = await renderEditor({ section: 'access' });
        harness.answer(serverId, CREDENTIAL_UPDATE_PATH, {
            status: 400,
            body: { error: 'invalid_audience' },
        });

        await screen.pressByTestIdAsync('team-credential-audience-everyone');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-audience-mode:everyone:brokered')).not.toBeNull());
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-edit-save');

        const { t } = await import('@/text');
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain(t('teams.credentials.errors.invalidAudience'));
        });
        // The refusal keeps the person where they are, with their draft.
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credential-edit-save');
        expect(routerBack).not.toHaveBeenCalled();
    });
});

it('keeps saved request restrictions when support is unavailable', async () => {
    const { screen } = await renderEditor({
        section: 'request_policy',
        requestPolicySupportUnavailable: true,
        resourceOverrides: { requestPolicy: {
            allowedModelIds: ['stored-model'],
            allowedProtocolKinds: null,
            reasoningEffort: null,
        } },
    });

    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('team-credential-request-policy-support-loading')).toBeNull();
        expect(screen.findByTestId('team-credential-request-policy-stored-unsupported')).not.toBeNull();
    });
    const clear = screen.findByTestId('team-credential-request-policy-clear');
    expect(clear?.props.accessibilityState?.disabled ?? clear?.props.disabled).toBe(true);
    const save = screen.findByTestId('team-credential-edit-save');
    expect(save?.props.accessibilityState?.disabled ?? save?.props.disabled).toBe(true);
    expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(0);
});

describe('TeamCredentialEditScreen with a name this Account cannot open', () => {
    // What the Home sends an Admin about somebody else's encrypted share: no source, and a name without their key.
    const lockedShare: Parameters<typeof teamCredentialResourceFixture>[0] = {
        custodianAccountId: 'account-grace',
        sourceOwnerDisplayName: 'Grace Hopper',
        displayName: { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(1)) }, recipientEnvelope: null },
        sourcePresentation: null,
        readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' },
        usageCapabilities: requestLimitCapabilities,
    };

    it('opens and saves Access without touching the name', async () => {
        const { screen } = await renderEditor({ section: 'access', sourceOwner: false, resourceOverrides: lockedShare });
        await screen.pressByTestIdAsync('team-credential-audience-everyone');
        await screen.pressByTestIdAsync('team-credential-audience-mode:everyone:brokered');
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(routerBack).toHaveBeenCalledOnce());
        expect(lastCredentialUpdateInput().replacement).toMatchObject({ allMembersAllowedRoutes: ['brokered'] });
        expect(lastCredentialUpdateInput().replacement).not.toHaveProperty('displayName');
    });

    it('opens and saves Limits without touching the name', async () => {
        const { screen } = await renderEditor({ section: 'limits', sourceOwner: false, resourceOverrides: lockedShare, usageLimits: [usageLimit('monthly')] });
        await screen.pressByTestIdAsync('team-credential-limit-edit:monthly');
        act(() => screen.changeTextByTestId('team-credential-limit-maximum', '50'));
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(routerBack).toHaveBeenCalledOnce());
        expect(lastCredentialUpdateInput().replacement?.usageLimitDelta?.upserts).toEqual([
            expect.objectContaining({ id: 'monthly', maximum: '50' }),
        ]);
        expect(lastCredentialUpdateInput().replacement).not.toHaveProperty('displayName');
    });

    it('opens Request policy', async () => {
        const { screen } = await renderEditor({ section: 'request_policy', sourceOwner: false, resourceOverrides: lockedShare });
        expect(screen.findByTestId('team-credential-edit-loading')).toBeNull();
    });

    it.each([
        { encryptedAccount: false, title: 'artifacts.browser.locked.plainTitle' },
        { encryptedAccount: true, title: 'common.unavailable' },
    ] as const)('opens and saves the whole editor and says why the name is closed (encrypted Account=$encryptedAccount)', async ({ encryptedAccount, title }) => {
        const { screen } = await renderEditor({ sourceOwner: false, resourceOverrides: lockedShare, usageLimits: [usageLimit('monthly')], encryptedAccount });
        await vi.waitFor(() => expect(findDeclaredRow(screen, 'team-credential-edit-name-locked')?.props.title).toBe(t(title)));
        expect(screen.findByTestId('team-credential-edit-name')).toBeNull();
        await screen.pressByTestIdAsync('team-credential-edit-use-policy:team_context_required');
        await screen.pressByTestIdAsync('team-credential-edit-save');
        await vi.waitFor(() => expect(routerBack).toHaveBeenCalledOnce());
        expect(lastCredentialUpdateInput().replacement).toMatchObject({ sessionUsePolicy: 'team_context_required' });
        expect(lastCredentialUpdateInput().replacement).not.toHaveProperty('displayName');
    });

    it('keeps loading while the name is still being opened', async () => {
        const dataKey = new Uint8Array(32).fill(27);
        const encryption = await createEncryptionFromAuthCredentials(encryptedAccountCredentials);
        const envelope = {
            encryptedDataKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'private-label' }), 'base64'),
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey),
        };
        const { content } = sealPrivateLabelV1({ mode: 'e2ee', binding: teamCredentialDisplayNameBinding('resource-1'), value: 'Evening key', dataKey,
            recipients: [{ accountId: 'account-ada', envelope }], randomBytes: length => new Uint8Array(length).fill(19) });
        const keys = createDeferred<void>();
        const { screen } = await renderEditor({
            sourceOwner: false, encryptedAccount: true, nameStillOpening: keys.promise,
            resourceOverrides: { ...lockedShare, displayName: { content, recipientEnvelope: envelope }, capabilities: { manageLimits: false } },
        });
        await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/account/encryption').length).toBeGreaterThan(0));
        expect(screen.findByTestId('team-credential-edit-loading')).not.toBeNull();
        expect(screen.findByTestId('team-credential-edit-name-locked')).toBeNull();
        await act(async () => keys.resolve());
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-credential-edit-name')?.props.value).toBe('Evening key'));
    });
});

describe('TeamCredentialEditScreen disclosure narrowing', () => {
    it.each(['group', 'member'] as const)('waits for Retry after the saved %s grant roster page fails', async (kind) => {
        const group = kind === 'group';
        const path = `/v1/teams/${group ? 'groups' : 'members'}/list`;
        const id = 'on-second-page';
        const resolvedName = 'Production';
        const first = group ? teamGroupFixture() : teamMembershipFixture();
        const second = group ? teamGroupFixture({ id, name: resolvedName }) : teamMembershipFixture({
            id, accountId: 'account-production', account: accountDisplayProfileFixture(resolvedName),
        });
        let pageAttempts = 0;
        const { screen } = await renderEditor({
            section: 'access',
            resourceOverrides: group
                ? { groupGrants: [{ teamGroupId: id, allowedRoutes: ['brokered'] }] }
                : { memberGrants: [{ teamMembershipId: id, allowedRoutes: ['brokered'] }] },
            beforeMount: (serverId) => harness.answer(serverId, path, {
                body: { items: [first], nextCursor: 'second' },
                select: (input) => (input as { cursor?: string }).cursor === 'second'
                    ? (++pageAttempts === 1 ? { status: 503 } : { body: { items: [second], nextCursor: null } })
                    : undefined,
            }),
        });
        const retry = `team-credential-audience-${kind}s-retry`;
        const row = `team-credential-audience-${kind}:${id}`;
        await vi.waitFor(() => expect(screen.findByTestId(retry)).not.toBeNull());
        expect(pageAttempts).toBe(1);
        expect(findDeclaredRow(screen, row)?.props.title).toBe(t('teams.credentials.limits.unknownSubject'));
        await screen.pressByTestIdAsync(retry);
        await vi.waitFor(() => expect(findDeclaredRow(screen, row)?.props.title).toContain(resolvedName));
    });

    it('identifies a locked Group on a saved Access grant', async () => {
        const { screen } = await renderEditor({
            section: 'access',
            groups: [teamGroupFixture({ id: 'group-locked', name: { kind: 'available',
                label: { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(1)) }, recipientEnvelope: null },
            } })],
            resourceOverrides: { groupGrants: [{ teamGroupId: 'group-locked', allowedRoutes: ['brokered'] }] },
        });
        await vi.waitFor(() => expect(findDeclaredRow(screen, 'team-credential-audience-group:group-locked')?.props.title)
            .toBe(t('artifacts.browser.locked.plainTitle')));
    });

    it('identifies an unnamed roster member on a saved direct grant', async () => {
        const { screen } = await renderEditor({
            section: 'access',
            roster: [teamMembershipFixture({
                id: 'membership-shore',
                accountId: 'account-shore',
                account: accountDisplayProfileFixture('', { name: null, firstName: null }),
            })],
            resourceOverrides: {
                deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] },
                directExportSupport: 'supported',
                memberGrants: [{ teamMembershipId: 'membership-shore', allowedRoutes: ['direct'] }],
            },
        });
        await vi.waitFor(() => {
            const row = findDeclaredRow(screen, 'team-credential-audience-member:membership-shore');
            expect(row?.props.title).toContain(t('accountDisplay.unnamed'));
            expect(row?.props.title).toContain(t('accountDisplay.shortId', { id: 'shore' }));
        });
    });
    it('shows the source refusal while keeping brokered sharing available', async () => {
        const message = "This imported Muse login doesn't report when it expires. Reconnect it with Meta sign-in to share it natively.";
        const { screen } = await renderEditor({ resourceOverrides: {
            directExportSupport: 'supported', directExportFailure: { code: 'access_only_expiry_unavailable', message },
        } });
        expect(screen.getTextContent()).toContain(message);
        expect(screen.findByTestId('team-credential-edit-ceiling:direct_allowed')?.props.disabled).toBe(true);
        expect(screen.findByTestId('team-credential-edit-ceiling:brokered_only')).not.toBeNull();
        expect(screen.findByTestId('team-credential-edit-ceiling:brokered_only')?.props.disabled).not.toBe(true);
    });
    // Child 01 §7.1 rule 5 and the §7.2 "Narrow direct ceiling" row: broker and
    // direct rights are independent, and narrowing withdraws only the direct
    // half. A direct-only grant ends; it never becomes broker use nobody chose.
    it('withdraws only direct delivery when the full editor narrows the ceiling', async () => {
        const { screen } = await renderEditor({
            approvalRequired: true,
            resourceOverrides: {
                deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] },
                directExportSupport: 'supported',
                allMembersAllowedRoutes: ['direct'],
                groupGrants: [
                    { teamGroupId: 'group-both', allowedRoutes: ['brokered', 'direct'] },
                    { teamGroupId: 'group-direct', allowedRoutes: ['direct'] },
                ],
                memberGrants: [
                    { teamMembershipId: 'membership-direct', allowedRoutes: ['direct'] },
                    { teamMembershipId: 'membership-brokered', allowedRoutes: ['brokered'] },
                ],
            },
        });

        await screen.pressByTestIdAsync('team-credential-edit-ceiling:brokered_only');
        await vi.waitFor(() => expect(screen.findByTestId('team-credential-edit-save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('team-credential-edit-save');

        await vi.waitFor(() => expect(harness.requestsFor(CREDENTIAL_UPDATE_PATH)).toHaveLength(1));
        expect(modalConfirm).toHaveBeenCalledOnce();
        expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
        const actionArgs = lastCredentialUpdateInput();
        expect(actionArgs.replacement).toMatchObject({
            allMembersAllowedRoutes: null,
            groupGrants: [{ teamGroupId: 'group-both', allowedRoutes: ['brokered'] }],
            memberGrants: [{ teamMembershipId: 'membership-brokered', allowedRoutes: ['brokered'] }],
            custodian: { deliveryPolicy: { preferredAllowedModes: ['brokered'] } },
        });
    });

    it('skips source discovery, limits, and request-policy support requests on focused section="access"', async () => {
        await renderEditor({ section: 'access' });
        expect(harness.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(0);
        expect(harness.requestsFor(LIMITS_LIST_PATH)).toHaveLength(0);
        expect(harness.requestsFor(REQUEST_POLICY_SUPPORT_PATH)).toHaveLength(0);
    });
});
