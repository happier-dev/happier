import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceCatalogEntryV1Schema, TeamCredentialResourceDiscoveryPageV1Schema, type TeamCredentialResourceListFilterV1 } from '@happier-dev/protocol/teams';

import { act, collectRenderedTestIds, createDeferred, renderScreen, standardCleanup, teamCapabilitiesFixture, teamCredentialDisplayNameFixture, teamCredentialResourceFixture, teamCredentialViewerFixture, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerPush = vi.hoisted(() => vi.fn());
const modalSpies = vi.hoisted(() => ({
    show: vi.fn((_config: unknown) => 'credential-filter-modal'),
    hide: vi.fn(),
}));

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({
        useRouter: () => ({ push: routerPush, back: vi.fn(), replace: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({ spies: modalSpies }).module;
    },
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
// Load the screen after transport boundaries, outside a test's interaction clock.
const { TeamCredentialsScreen } = await import('./TeamCredentialsScreen');
const { TeamNewMembersKeys } = await import('../newMembers/TeamNewMembersKeys');
const { TeamSection } = await import('../TeamSection');

const TEAM_GET_PATH = '/v1/teams/get';
const CREDENTIALS_LIST_PATH = '/v1/teams/credential-resources/list';

async function renderCredentials(serverId: string) {
    return renderScreen(<TeamCredentialsScreen serverId={serverId} teamId="team-1" />);
}

async function chooseCredentialFilter(
    screen: Awaited<ReturnType<typeof renderCredentials>>,
    filter: TeamCredentialResourceListFilterV1,
): Promise<void> {
    await screen.pressByTestIdAsync('team-credentials-filter');
    const config = modalSpies.show.mock.lastCall?.[0] as undefined | Readonly<{
        props: Readonly<{ onSelect(optionId: TeamCredentialResourceListFilterV1): void }>;
    }>;
    if (!config) throw new Error('Expected the credential filter options');
    await act(async () => config.props.onSelect(filter));
}

async function addHome(options?: Readonly<{ credentialResourcesEnabled?: boolean }>): Promise<string> {
    const serverId = await harness.addHome({
        name: 'Home A',
        serverUrl: 'https://home-a.example',
        accountId: 'account-ada',
        teamsEnabled: true,
        credentialResourcesEnabled: options?.credentialResourcesEnabled ?? true,
    });
    await harness.selectHomes([serverId]);
    harness.answer(serverId, TEAM_GET_PATH, {
        body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
    });
    harness.answer(serverId, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, { body: TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources: [], nextCursor: null, failures: [] }) });
    return serverId;
}

async function waitForTestId(
    screen: Awaited<ReturnType<typeof renderCredentials>>,
    testID: string,
): Promise<void> {
    await vi.waitFor(() => {
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(testID);
    });
}

beforeEach(async () => {
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetTeamActionClientForTests();
    await harness.reset();
    await harness.selectHomes([]);
    routerPush.mockReset();
    modalSpies.show.mockClear();
    modalSpies.hide.mockClear();
});

afterEach(() => {
    standardCleanup();
});

describe('TeamCredentialsScreen', () => {
    it('keeps one live credential projection for the header and list', async () => {
        const owner = await import('./useTeamCredentialsProjection');
        const project = owner.useTeamCredentialsProjection;
        let active = 0;
        const observed = vi.spyOn(owner, 'useTeamCredentialsProjection').mockImplementation(function useObservedProjection(...args) {
            const result = project(...args);
            React.useEffect(() => {
                active++;
                return () => { active--; };
            }, []);
            return result;
        });
        try {
            const serverId = await addHome();
            harness.answer(serverId, CREDENTIALS_LIST_PATH, { body: {
                resources: [teamCredentialResourceFixture()],
                viewer: teamCredentialViewerFixture({ manageCredentials: true, offerOwnCredential: true }),
                nextCursor: null,
            } });
            const screen = await renderCredentials(serverId);
            await waitForTestId(screen, 'team-credentials-share');
            expect(active).toBe(1);
            await screen.unmount();
            expect(active).toBe(0);
        } finally {
            observed.mockRestore();
        }
    });

    it.each([
        { status: 400, error: 'invalid_resource_input', message: 'teams.credentials.errors.invalidResourceRead', signIn: false },
        { status: 404, error: 'not_found_or_not_visible', message: 'teams.credentials.detail.notFound', signIn: false },
        { status: 503, error: 'feature_disabled', message: 'teams.credentials.errors.featureDisabled', signIn: false },
        { status: 503, error: 'team_authentication_policy_unavailable', message: 'teams.credentials.externalApi.authenticationUnavailable', signIn: false },
        { status: 403, error: 'team_authentication_required', message: 'teams.credentials.errors.teamAuthenticationRequired', signIn: true },
    ])('names the credential list refusal $error and offers a working action', async ({ status, error, message, signIn }) => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, { status, body: { error } });

        const screen = await renderCredentials(serverId);

        await vi.waitFor(() => expect(screen.getTextContent()).toContain(message));
        expect(screen.findByTestId('team-credentials-error')).not.toBeNull();
        expect(screen.findByTestId('team-credentials-error-retry')).toBeNull();
        expect(screen.findByTestId('team-credentials-retry')).toBeNull();
        expect(screen.findByTestId('team-credentials-sign-in') !== null).toBe(signIn);
        if (signIn) {
            await screen.pressByTestIdAsync('team-credentials-sign-in');
            const signInUrl = new URL(routerPush.mock.lastCall?.[0] ?? '', 'https://app.example');
            expect(signInUrl.pathname).toBe('/teams/team-1/sign-in');
            expect(signInUrl.searchParams.get('serverId')).toBe(serverId);
        }
    });

    it.each([
        { status: 404, error: 'not_found_or_not_visible', message: 'teams.credentials.detail.notFound', signIn: false },
        { status: 403, error: 'team_authentication_required', message: 'teams.credentials.errors.teamAuthenticationRequired', signIn: true },
    ])('preserves the credential list refusal $error on the new member Keys surface', async ({ status, error, message, signIn }) => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, { status, body: { error } });
        const screen = await renderScreen(<TeamSection serverId={serverId} teamId="team-1" title="New Members">
            {context => <TeamNewMembersKeys context={context} />}
        </TeamSection>);

        await vi.waitFor(() => expect(screen.getTextContent()).toContain(message));
        expect(screen.findByTestId('team-new-members-keys-failed-retry')).toBeNull();
        expect(screen.findByTestId('team-new-members-keys-sign-in') !== null).toBe(signIn);
        if (signIn) {
            await screen.pressByTestIdAsync('team-new-members-keys-sign-in');
            const destination = new URL(routerPush.mock.lastCall?.[0] ?? '', 'https://app.example');
            expect(destination.pathname).toBe('/teams/team-1/sign-in');
            expect(destination.searchParams.get('serverId')).toBe(serverId);
        }
    });

    it('tells shares with names this Account cannot open apart by who shared them', async () => {
        const serverId = await addHome();
        const lockedShare = (id: string, custodianAccountId: string, sourceOwnerDisplayName: string) => teamCredentialResourceFixture({
            id, custodianAccountId, sourceOwnerDisplayName, source: null, allMembersAllowedRoutes: ['direct'],
            displayName: { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64).fill(1)) }, recipientEnvelope: null },
            ...(id === 'resource-1' ? { sourcePresentation: null, readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' } } : {}),
        });
        harness.answer(serverId, CREDENTIALS_LIST_PATH, { body: {
            resources: [
                lockedShare('resource-1', 'account-grace', 'Grace Hopper'), lockedShare('resource-2', 'account-alan', 'Alan Turing'),
                teamCredentialResourceFixture({ id: 'resource-3', custodianAccountId: 'account-alan', sourceOwnerDisplayName: 'Alan Turing', source: null }),
            ],
            viewer: teamCredentialViewerFixture({ manageCredentials: true }), nextCursor: null,
        } });
        const screen = await renderCredentials(serverId);
        const row = (id: string) => screen.findAllByTestId(`team-credentials-row:${id}`)[0];
        await vi.waitFor(() => expect(row('resource-1')?.props.title).toBe('artifacts.browser.locked.plainTitle'));
        expect(row('resource-1')?.props.subtitle.split('\n')[0]).toBe('teams.credentials.source.providerConnection · teams.credentials.delivery.direct · session.sharing.sharedBy(name=Grace Hopper)');
        // The service is known without the name: it says which account this is.
        expect(row('resource-2')?.props.subtitle).toBe('Subscription · teams.credentials.source.connectedAccount · teams.credentials.delivery.direct · session.sharing.sharedBy(name=Alan Turing)');
        expect(row('resource-1')?.props.accessibilityLabel).toContain('artifacts.browser.locked.plainTitle, ');
        expect(row('resource-1')?.props.accessibilityLabel).toContain('session.sharing.sharedBy(name=Grace Hopper)');
        // A readable row stays as it was.
        expect(row('resource-3')?.props.title).toBe('Claude Enterprise');
        expect(row('resource-3')?.props.subtitle).not.toContain('session.sharing.sharedBy');
    });

    it('opens aggregate usage for a credential administrator even with no shared credentials', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, { body: {
            resources: [], viewer: teamCredentialViewerFixture({ manageCredentials: true }),
        } });
        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-usage');
        screen.pressByTestId('team-credentials-usage');
        expect(routerPush).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/credentials/usage`);
    });

    it.each([
        { alsoAdministered: false, readiness: { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' } },
        { alsoAdministered: true, readiness: { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' } },
        { alsoAdministered: false, readiness: { kind: 'available' } },
    ] as const)('shows the brokered-only recipient share (state=$readiness.kind, also administered=$alsoAdministered)', async ({ alsoAdministered, readiness }) => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: { resources: [], viewer: teamCredentialViewerFixture({ offerOwnCredential: true }) },
        });
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'shared-resource', teamId: 'team-1', displayName: teamCredentialDisplayNameFixture('Shared Codex'), resourceRevision: 1,
            sourcePresentation: teamCredentialResourceFixture().sourcePresentation,
            readiness,
            recoveryAction: 'source_owner_action', allowedRoutes: ['brokered'],
            mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
            sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [],
        });
        if (alsoAdministered) harness.answer(serverId, CREDENTIALS_LIST_PATH, { body: {
            resources: [teamCredentialResourceFixture({ id: resource.id, displayName: resource.displayName, readiness: resource.readiness })],
            viewer: teamCredentialViewerFixture({ offerOwnCredential: true }),
        } });
        harness.answer(serverId, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, { body: TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources: [resource], nextCursor: null, failures: [] }) });
        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-row:shared-resource');
        await waitForTestId(screen, 'team-credentials-share');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credentials-empty');
        const { resourceStateLabel } = await import('./teamCredentialPresentation');
        if (resource.readiness.kind !== 'available') expect(screen.getTextContent()).toContain(resourceStateLabel(resource.readiness));
        expect(collectRenderedTestIds(screen.tree.toJSON()).filter(id => id === 'team-credentials-row:shared-resource')).toHaveLength(1);
        expect(harness.requestsFor(CREDENTIALS_LIST_PATH)).toHaveLength(1);
        expect(harness.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(1);
        screen.pressByTestId('team-credentials-row:shared-resource');
        expect(routerPush).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/credentials/shared-resource`);
    });

    it('waits for the recipient catalog before claiming empty and preserves a failed read as retryable', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: { resources: [], viewer: teamCredentialViewerFixture({ offerOwnCredential: true }) },
        });
        const held = createDeferred<void>();
        harness.answer(serverId, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, {
            respondAfter: held.promise, body: TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources: [], nextCursor: null, failures: [] }),
        });
        const screen = await renderCredentials(serverId);
        await vi.waitFor(() => expect(harness.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(1));
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credentials-loading');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credentials-empty');
        held.resolve();
        await waitForTestId(screen, 'team-credentials-empty');

        const { refreshTeamCredentialResourceCatalog } = await import('@/sync/engine/teams/teamsDirectoryEngine');
        harness.answer(serverId, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, { dispatchThenFail: true });
        await refreshTeamCredentialResourceCatalog({ serverId, accountId: 'account-ada' }, { serverId, teamId: 'team-1' });
        await waitForTestId(screen, 'team-credentials-error');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credentials-empty');
        harness.answer(serverId, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, { body: TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources: [], nextCursor: null, failures: [] }) });
        await screen.pressByTestIdAsync('team-credentials-retry');
        await waitForTestId(screen, 'team-credentials-empty');
    });

    it('renders each resource from the one list answer and opens it by its exact address', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: {
                resources: [teamCredentialResourceFixture({ allMembersAllowedRoutes: ['brokered'] })],
                viewer: teamCredentialViewerFixture({ manageCredentials: true }),
            },
        });

        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-row:resource-1');

        const calls = harness.requestsFor(CREDENTIALS_LIST_PATH);
        expect(calls.every((call) => call.serverId === serverId)).toBe(true);
        // The row summary is presentation-ready: nothing here opens a second
        // request per row for an audience, a source or a status.
        expect(calls).toHaveLength(1);

        screen.pressByTestId('team-credentials-row:resource-1');
        expect(routerPush).toHaveBeenCalledWith(
            `/settings/teams/${serverId}/team-1/credentials/resource-1`,
        );
    });

    it('explains a viewer the Home denies rather than showing an empty administration list', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: { resources: [], viewer: teamCredentialViewerFixture({}) },
        });

        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-forbidden');

        // An empty list would say "there is nothing here"; the Home said "this
        // is not yours to administer", which is a different answer.
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credentials-empty');
    });

    it('offers the one way into sharing a source to whoever the Home says may offer one', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: { resources: [], viewer: teamCredentialViewerFixture({ offerOwnCredential: true }) },
        });

        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-empty-share');

        // Offering your own source is a separate decision from administering
        // the Team's resources, so someone who may only offer still reaches the
        // editor instead of being told the page is not theirs.
        screen.pressByTestId('team-credentials-empty-share');
        expect(routerPush).toHaveBeenCalledWith(
            `/settings/teams/${serverId}/team-1/credentials/new`,
        );
    });

    it('puts the share action at the page header end beside the list, as Groups and Invitations do', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: {
                resources: [teamCredentialResourceFixture({ allMembersAllowedRoutes: ['brokered'] })],
                viewer: teamCredentialViewerFixture({ manageCredentials: true, offerOwnCredential: true }),
            },
        });

        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-row:resource-1');
        await waitForTestId(screen, 'team-credentials-share');

        const header = screen.tree.root.findByProps({ testID: 'team-page-header' });
        expect(header.findAll((node) => node.props.testID === 'team-credentials-share').length).toBeGreaterThan(0);
        screen.pressByTestId('team-credentials-share');
        expect(routerPush).toHaveBeenCalledWith(
            `/settings/teams/${serverId}/team-1/credentials/new`,
        );
    });

    it('hides the share entry from a viewer the Home does not let offer a source', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: {
                resources: [teamCredentialResourceFixture({ allMembersAllowedRoutes: ['brokered'] })],
                viewer: teamCredentialViewerFixture({ manageCredentials: true }),
            },
        });

        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-row:resource-1');

        // Managing this Team's resources does not by itself make you able to
        // offer one of your own, and a control that would only be refused is
        // absent rather than disabled.
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credentials-share');
    });

    it('reads nothing when the Home has not enabled shared credentials', async () => {
        const serverId = await addHome({ credentialResourcesEnabled: false });

        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-unavailable');

        expect(harness.requestsFor(CREDENTIALS_LIST_PATH)).toHaveLength(0);
    });

    it('keeps rows already read on screen and offers a retry when a refresh fails', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: {
                resources: [teamCredentialResourceFixture({ allMembersAllowedRoutes: ['brokered'] })],
                viewer: teamCredentialViewerFixture({ manageCredentials: true }),
                nextCursor: 'old-page-2',
            },
        });

        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-load-more');

        harness.answer(serverId, CREDENTIALS_LIST_PATH, { status: 503, body: { error: 'unavailable' } });
        const { refreshTeamCredentialResources } = await import('@/sync/engine/teams/teamsDirectoryEngine');
        await refreshTeamCredentialResources(
            { serverId, accountId: 'account-ada' },
            { serverId, teamId: 'team-1' },
        );

        await waitForTestId(screen, 'team-credentials-retry');
        // Continuity: an unreachable Home does not blank a list it already answered.
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credentials-row:resource-1');

        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: {
                resources: [teamCredentialResourceFixture({ id: 'resource-fresh' })],
                viewer: teamCredentialViewerFixture({ manageCredentials: true }),
            },
        });
        await screen.pressByTestIdAsync('team-credentials-retry');
        await waitForTestId(screen, 'team-credentials-row:resource-fresh');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credentials-row:resource-1');
    });

    it('keeps earlier resource pages visible and retries the exact failed continuation', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: {
                resources: [teamCredentialResourceFixture({ id: 'resource-1', displayName: 'Alpha' })],
                viewer: teamCredentialViewerFixture({ manageCredentials: true }),
                nextCursor: 'resource-page-2',
            },
        });

        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-load-more');

        harness.answer(serverId, CREDENTIALS_LIST_PATH, { status: 503, body: { error: 'unavailable' } });
        await screen.pressByTestIdAsync('team-credentials-load-more');

        await waitForTestId(screen, 'team-credentials-retry');
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-credentials-row:resource-1');
        expect(harness.requestsFor(CREDENTIALS_LIST_PATH).at(-1)?.input).toMatchObject({
            cursor: 'resource-page-2',
        });

        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: {
                resources: [
                    // A page boundary may repeat its last row while the Home is
                    // changing; the retained sequence owns id-based dedupe.
                    teamCredentialResourceFixture({ id: 'resource-1', displayName: 'Alpha' }),
                    teamCredentialResourceFixture({ id: 'resource-2', displayName: 'Alpha' }),
                ],
                viewer: teamCredentialViewerFixture({ manageCredentials: true }),
                nextCursor: null,
            },
        });
        await screen.pressByTestIdAsync('team-credentials-retry');

        await waitForTestId(screen, 'team-credentials-row:resource-2');
        const renderedIds = collectRenderedTestIds(screen.tree.toJSON());
        expect(renderedIds.filter((id) => id === 'team-credentials-row:resource-1')).toHaveLength(1);
        expect(renderedIds.indexOf('team-credentials-row:resource-1'))
            .toBeLessThan(renderedIds.indexOf('team-credentials-row:resource-2'));
        expect(harness.requestsFor(CREDENTIALS_LIST_PATH).at(-1)?.input).toMatchObject({
            cursor: 'resource-page-2',
        });
    });

    it('offers no filter while the list is short enough to read at a glance', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: {
                resources: [teamCredentialResourceFixture({ displayName: 'Needs review' })],
                viewer: teamCredentialViewerFixture({ manageCredentials: true }),
                nextCursor: null,
            },
        });

        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-row:resource-1');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credentials-filter');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credentials-search');
    });

    it('refreshes only the selected Home filter, preserves page actions, and revalidates All on return', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: {
                resources: Array.from({ length: 10 }, (_, index) => teamCredentialResourceFixture({
                    id: `resource-${index}`,
                    displayName: `Shared account ${index}`,
                })),
                viewer: teamCredentialViewerFixture({ manageCredentials: true, offerOwnCredential: true }),
                nextCursor: null,
            },
        });

        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-filter');
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: {
                resources: [],
                viewer: teamCredentialViewerFixture({ manageCredentials: true, offerOwnCredential: true }),
                nextCursor: null,
            },
        });
        await chooseCredentialFilter(screen, 'needs_attention');

        await waitForTestId(screen, 'team-credentials-clear-filters');
        expect(screen.findByTestId('team-credentials-share')).toBeTruthy();
        expect(screen.findByTestId('team-credentials-usage')).toBeTruthy();
        const filters = () => harness.requestsFor(CREDENTIALS_LIST_PATH).map(({ input }) =>
            (input as { filter: string }).filter);
        expect(filters()).toEqual(['all', 'needs_attention']);

        harness.answer(serverId, CREDENTIALS_LIST_PATH, { select: input => ({ body: {
            resources: (input as { filter: string }).filter === 'all'
                ? [teamCredentialResourceFixture({ id: 'current-all', displayName: 'Current shared account' })]
                : [teamCredentialResourceFixture({ id: 'attention', displayName: 'Needs attention' })],
            viewer: teamCredentialViewerFixture({ manageCredentials: true, offerOwnCredential: true }),
            nextCursor: null,
        } }) });
        await act(async () => {
            publishHomeAccountChange(serverId, [TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        });
        await waitForTestId(screen, 'team-credentials-row:attention');
        expect(filters()).toEqual(['all', 'needs_attention', 'needs_attention']);

        await chooseCredentialFilter(screen, 'all');
        await waitForTestId(screen, 'team-credentials-row:current-all');
        expect(filters()).toEqual(['all', 'needs_attention', 'needs_attention', 'all']);
    });

    it('keeps credential actions withdrawn while the selected filter shows a sign-in refusal', async () => {
        const serverId = await addHome();
        const allResources = {
            resources: Array.from({ length: 10 }, (_, index) => teamCredentialResourceFixture({
                id: `resource-${index}`,
                displayName: `Shared account ${index}`,
            })),
            viewer: teamCredentialViewerFixture({ manageCredentials: true, offerOwnCredential: true }),
            nextCursor: null,
        };
        harness.answer(serverId, CREDENTIALS_LIST_PATH, { body: allResources });
        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-filter');
        await act(async () => screen.changeTextByTestId('team-credentials-search', 'Shared'));
        expect(screen.findByTestId('team-credentials-usage')).not.toBeNull();
        expect(screen.findByTestId('team-credentials-share')).not.toBeNull();

        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            status: 403,
            body: { error: 'team_authentication_required' },
        });
        await chooseCredentialFilter(screen, 'needs_attention');
        await waitForTestId(screen, 'team-credentials-sign-in');
        expect(screen.findByTestId('team-credentials-usage')).toBeNull();
        expect(screen.findByTestId('team-credentials-share')).toBeNull();

        harness.answer(serverId, CREDENTIALS_LIST_PATH, { body: allResources });
        const allScreen = await renderCredentials(serverId);
        await waitForTestId(allScreen, 'team-credentials-share');
        await act(async () => screen.changeTextByTestId('team-credentials-search', 'Shared account'));
        expect(screen.findByTestId('team-credentials-sign-in')).not.toBeNull();
        expect(screen.findByTestId('team-credentials-usage')).toBeNull();
        expect(screen.findByTestId('team-credentials-share')).toBeNull();
    });

    it('keeps successive private-label searches local and shows the current query', async () => {
        const serverId = await addHome();
        harness.answer(serverId, CREDENTIALS_LIST_PATH, { body: {
            resources: [
                teamCredentialResourceFixture({ id: 'old-search', displayName: 'Old result' }),
                teamCredentialResourceFixture({ id: 'new-search', displayName: 'New result' }),
                ...Array.from({ length: 8 }, (_, index) => teamCredentialResourceFixture({ id: `initial-${index}`, displayName: `Initial ${index}` })),
            ],
            viewer: teamCredentialViewerFixture({ manageCredentials: true }),
            nextCursor: null,
        } });
        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-search');
        const reads = harness.requestsFor(CREDENTIALS_LIST_PATH).length;
        screen.changeTextByTestId('team-credentials-search', 'old');
        await waitForTestId(screen, 'team-credentials-row:old-search');
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credentials-row:new-search'));
        screen.changeTextByTestId('team-credentials-search', 'new');
        await waitForTestId(screen, 'team-credentials-row:new-search');
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-credentials-row:old-search'));
        expect(harness.requestsFor(CREDENTIALS_LIST_PATH)).toHaveLength(reads);
    });

    it('renders the two-line row the Home projected, without manager-private facts or raw source identity', async () => {
        const serverId = await addHome();
        const privateSource = {
            v: 1 as const,
            kind: 'connected_pool' as const,
            target: {
                kind: 'group' as const,
                service: { pluginId: 'private.plugin-id', localId: 'private-service-id' },
                groupId: 'private-source-group-id',
            },
            poolIncarnation: 'private-pool-incarnation',
        };
        harness.answer(serverId, CREDENTIALS_LIST_PATH, {
            body: {
                resources: [
                    // A manager's own row: the Home disclosed its audience.
                    teamCredentialResourceFixture({
                        id: 'resource-1',
                        displayName: teamCredentialDisplayNameFixture('Managed credential'),
                        sourceOwnerDisplayName: 'Ada Lovelace',
                        sessionUsePolicy: 'team_context_required',
                        activeUsageLimitCount: 2,
                        allMembersAllowedRoutes: ['brokered'],
                        usageCapabilities: {
                            inferenceRequests: 'available',
                            totalTokens: 'available',
                            costUsd: 'unavailable',
                            limitCoverage: 'brokered_only',
                        },
                        source: privateSource,
                    }),
                    // A source custodian who is not a manager: the Home masked
                    // the audience and every manager-private default.
                    teamCredentialResourceFixture({
                        id: 'resource-2',
                        displayName: teamCredentialDisplayNameFixture('Offered credential'),
                        sourceOwnerDisplayName: 'Ada Lovelace',
                        allMembersAllowedRoutes: ['direct'],
                        capabilities: {
                            manageAudience: false,
                            managePolicy: false,
                            manageLimits: false,
                            updateBrokerPlacement: true,
                            narrowDisclosure: true, widenDisclosure: false,
                            refreshDirectMaterial: true,
                            disable: true,
                            enable: true,
                            delete: true,
                        },
                        source: privateSource,
                    }),
                ],
                viewer: teamCredentialViewerFixture({ manageCredentials: true }),
                nextCursor: null,
            },
        });

        const screen = await renderCredentials(serverId);
        await waitForTestId(screen, 'team-credentials-row:resource-1');
        // The declared row carries the projection; the painted host only carries its text.
        const managed = screen.findAllByTestId('team-credentials-row:resource-1')[0];
        const offered = screen.findAllByTestId('team-credentials-row:resource-2')[0];
        // Source family and disclosed delivery on one line, the Home's state on the other.
        expect(managed?.props.subtitle).toBe(
            // A healthy resource says nothing about its state (craft: healthy is quiet).
            'teams.credentials.source.pool · teams.credentials.delivery.brokered · teams.credentials.sharedByYou',
        );
        // A masked audience is not "direct" and masked policy defaults are not facts.
        expect(offered?.props.subtitle).toBe('teams.credentials.source.pool · teams.credentials.sharedByYou');
        const text = screen.getTextContent();
        for (const privateFact of [
            'teams.credentials.usePolicy.teamContextRequired',
            'teams.credentials.usePolicy.personalAllowed',
            'teams.credentials.requestPolicy.summaryNone',
            'teams.credentials.limits.empty',
            'teams.credentials.limits.metric.requests',
            'private.plugin-id',
            'private-service-id',
            'private-source-group-id',
            'private-pool-incarnation',
        ]) expect(text).not.toContain(privateFact);
    });
});
